#!/usr/bin/env python3
"""Weigh the Rust workspace's dependency tree from `cargo metadata`.

Usage (from the repository root):

    cargo metadata --format-version 1 --locked \
        --filter-platform x86_64-unknown-linux-gnu > tmp/meta.json
    python3 src/scripts/rust-dep-weight.py tmp/meta.json [--top 20] [--markdown]

It prints three tables:

1. Totals: packages in the resolve, unique crate names, names present in
   more than one version.
2. Duplicates: every crate name resolved in two or more versions, and for
   each version the packages that depend on it directly (its parents).
3. The heaviest direct dependencies of the workspace members. For each
   crate a member names in its manifest, two numbers:
   - `closure`: every package reachable from it (itself included);
   - `exclusive`: the packages that would leave the resolve if no member
     depended on it any more (reachability recomputed with every
     member -> crate edge removed). This is the number a removal or a
     replacement actually buys; `closure` overstates crates shared with
     the rest of the tree (`syn`, `serde`, `tokio`).

Why `cargo metadata` and not `cargo tree`: the resolve graph is JSON with
package ids, so the exclusive count (a set difference of two reachability
walks) is a few lines here and impractical over `cargo tree`'s text.

Platform: pass `--filter-platform` to `cargo metadata` to count what a
Linux build compiles; without it the resolve includes every target's
crates (the `windows-*` families, `objc2`, `core-foundation`), which is
what the lockfile holds but not what a build here compiles.

Dev-dependencies count only from workspace members (cargo never resolves
a dependency's dev-dependencies), so a member's test-only crates are part
of its weight, flagged with `dev` in the kinds column.
"""

import argparse
import collections
import json
import sys


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("metadata", help="path to `cargo metadata` JSON output")
    parser.add_argument("--top", type=int, default=20, help="rows in the heaviest table")
    parser.add_argument("--markdown", action="store_true", help="print Markdown tables")
    parser.add_argument(
        "--sort", choices=["exclusive", "closure"], default="exclusive", help="order of the heaviest table"
    )
    args = parser.parse_args()

    with open(args.metadata, encoding="utf-8") as handle:
        meta = json.load(handle)

    # ==========================================================================
    # The graph
    # ==========================================================================

    # Package ids are long (`registry+https://...#name@version`); keep a short
    # label for printing and the graph keyed by id.
    packages = {pkg["id"]: pkg for pkg in meta["packages"]}
    label = {pid: f'{pkg["name"]} {pkg["version"]}' for pid, pkg in packages.items()}
    members = set(meta["workspace_members"])

    # `edges[parent]` is a list of (child id, set of dependency kinds). A kind
    # of None in cargo's output means a normal dependency.
    edges: dict[str, list[tuple[str, set[str]]]] = {}
    for node in meta["resolve"]["nodes"]:
        out = []
        for dep in node["deps"]:
            kinds = {k["kind"] or "normal" for k in dep["dep_kinds"]}
            out.append((dep["pkg"], kinds))
        edges[node["id"]] = out

    def reachable(roots, skip_edge=lambda parent, child: False):
        """Every package reachable from `roots`, roots included."""
        seen = set()
        stack = list(roots)
        while stack:
            pid = stack.pop()
            if pid in seen:
                continue
            seen.add(pid)
            for child, _ in edges.get(pid, ()):
                if not skip_edge(pid, child):
                    stack.append(child)
        return seen

    everything = reachable(members)

    # ==========================================================================
    # Totals and duplicates
    # ==========================================================================

    by_name = collections.defaultdict(set)
    for pid in everything:
        by_name[packages[pid]["name"]].add(pid)
    duplicates = {name: pids for name, pids in by_name.items() if len(pids) > 1}

    parents = collections.defaultdict(set)
    for parent in everything:
        for child, _ in edges.get(parent, ()):
            parents[child].add(parent)

    # ==========================================================================
    # Weight of each direct dependency
    # ==========================================================================

    # Direct dependencies: what the members name, not counting the members
    # themselves (a member depending on another member is internal).
    direct: dict[str, set[str]] = collections.defaultdict(set)  # dep id -> kinds
    direct_users: dict[str, set[str]] = collections.defaultdict(set)
    for member in members:
        for child, kinds in edges.get(member, ()):
            if child in members:
                continue
            direct[child] |= kinds
            direct_users[child].add(packages[member]["name"])

    rows = []
    for dep, kinds in direct.items():
        closure = reachable([dep])
        # Removing the crate means no member edge reaches it; anything still
        # reachable from the members stays (it is shared with another path).
        without = reachable(members, lambda parent, child, dep=dep: parent in members and child == dep)
        exclusive = everything - without
        rows.append((len(exclusive), len(closure), dep, kinds))
    if args.sort == "closure":
        rows.sort(key=lambda row: (-row[1], -row[0], label[row[2]]))
    else:
        rows.sort(key=lambda row: (-row[0], -row[1], label[row[2]]))

    # ==========================================================================
    # Output
    # ==========================================================================

    out = sys.stdout
    out.write(
        f"packages: {len(everything)}, unique names: {len(by_name)}, "
        f"names in two or more versions: {len(duplicates)}\n\n"
    )

    if args.markdown:
        out.write("| crate | versions | pulled by (direct parents) |\n|---|---|---|\n")
    for name in sorted(duplicates):
        pids = sorted(duplicates[name], key=lambda pid: packages[pid]["version"])
        cells = []
        for pid in pids:
            who = sorted({packages[p]["name"] for p in parents[pid]})
            shown = ", ".join(who[:4]) + (f" +{len(who) - 4}" if len(who) > 4 else "")
            cells.append(f'{packages[pid]["version"]} <- {shown or "(member)"}')
        versions = ", ".join(packages[pid]["version"] for pid in pids)
        if args.markdown:
            out.write(f"| {name} | {versions} | {'; '.join(cells)} |\n")
        else:
            out.write(f"{name}: " + " | ".join(cells) + "\n")
    out.write("\n")

    if args.markdown:
        out.write("| direct dependency | exclusive | closure | kinds | used by |\n|---|---|---|---|---|\n")
    for exclusive, closure, dep, kinds in rows[: args.top]:
        users = ", ".join(sorted(direct_users[dep]))
        kind_text = ",".join(sorted(kinds))
        if args.markdown:
            out.write(f"| {label[dep]} | {exclusive} | {closure} | {kind_text} | {users} |\n")
        else:
            out.write(f"{exclusive:5} {closure:5}  {label[dep]:40} {kind_text:18} {users}\n")


if __name__ == "__main__":
    main()
