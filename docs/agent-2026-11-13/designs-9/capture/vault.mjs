// SPDX-License-Identifier: AGPL-3.0-only
// The vault the critique's shots are taken in: forty files in nested
// folders, the kind a person keeps (a garden, a book in progress, a
// journal), so that every pane has real content to show.
//
// `MAIN` is the note most shots show. It has headings six deep (the
// outline), links to notes that exist and to two that do not (the links
// panel's "not written" list), and is linked to from five notes
// (backlinks). Its comment folder holds two threads, one with a reply,
// and reactions. A nested list near its end is where the selection menu
// is opened. `QUIET` has no headings, no links either way, no comments
// and no history: the empty states.

export const MAIN = 'garden/Pruning plan.md'
export const QUIET = 'Scratch.md'
export const DOODLE = 'garden/Orchard map.md'

const main = `# Pruning plan, winter 2026

The orchard needs a proper winter prune this year. The notes below follow
the [[Soil tests]] from October and the frost window in [[Frost dates]].
Varieties are described in [[Apples]] and [[Pears]]; tools still to buy are
in [[Pruning tools]], and Ruth wants a page on [[Ladder safety]].

## Before the first frost

Most of the work waits until the leaves are down, but two jobs cannot.

### The old Bramley

The Bramley by the gate carries most of the crop and most of the trouble.
Last year's water shoots shaded the centre and the fruit there stayed small.

#### Leaders

Take each leader back by a third, to an outward-facing bud.

##### Tip-bearers

Leave the tip-bearing laterals alone: cutting them removes next year's fruit.

###### Spur thinning on the north side

Thin the oldest spur systems to two or three buds, starting from the trunk.

### The hedge line

Cut the hawthorn back before the birds start nesting in March.

## The young trees

Formative pruning only: an open centre, three or four main branches.

### Ashmead's Kernel

Planted 2024 on MM106. See [[Ashmead's Kernel]] for the notes from the nursery.

### Blenheim Orange

Vigorous and triploid; it needs room, and a pollinator either side.

## Tools and timing

- Secateurs, cleaned and sharpened
- The long-handled loppers
  - New blades ordered from [[Hedgerow nursery]]
    - Expected before the 30th
    - Fit them the weekend after
  - The old pair goes to the allotment shed
- A pruning saw for anything over 2 cm

## Open questions

Is it worth grafting a second variety onto the Bramley? Marek thinks so;
the research in [[Grafting methods]] is less sure.
`

const lines = (title, body) => `# ${title}\n\n${body}\n`

export const files = {
    [MAIN]: main,
    [QUIET]: 'A few words with nothing around them: no heading, no link, no comment.\n\nThe next idea goes here.\n',
    'Inbox.md': lines('Inbox', '- Ask Ruth about the ladder\n- Finish the [[Pruning plan]] before the frost\n- Order stakes for the young trees'),
    'Reading list.md': lines('Reading list', '- Bunyard, *The Anatomy of Dessert*\n- Hogg, *The Fruit Manual*\n- Pollan, *The Botany of Desire*'),
    'garden/Soil tests.md': lines('Soil tests', 'pH 6.4 by the gate, 6.9 under the walnut. Potassium low in the north bed.'),
    [DOODLE]: lines('Orchard map', 'Where each tree stands, drawn from the gate. The [[Pruning plan]] follows this order.') + '\n```doodle orchard-map.svg\n```\n',
    'templates/Meeting.md': lines('{{title}}', 'Present:\n\nAgreed:'),
    'garden/suppliers/Hedgerow nursery.md': lines('Hedgerow nursery', 'Open Thursday to Sunday. Ask for Ines; she knows the rootstocks.'),
    'garden/suppliers/Seed swap.md': lines('Seed swap', 'The village hall, second Saturday of February.'),
    'garden/varieties/Apples.md': lines('Apples', 'Bramley, Ashmead\'s Kernel, Blenheim Orange, Egremont Russet.'),
    'garden/varieties/Pears.md': lines('Pears', 'Conference and Doyenné du Comice, both on Quince A.'),
    'garden/varieties/Plums.md': lines('Plums', 'Victoria, and a damson in the hedge.'),
    "garden/varieties/heritage/Ashmead's Kernel.md": lines("Ashmead's Kernel", 'Gloucester, about 1700. Russeted, sharp, keeps until March.'),
    'garden/varieties/heritage/Blenheim Orange.md': lines('Blenheim Orange', 'Oxfordshire, 1740. A cooker that becomes a dessert apple by Christmas.'),
    'garden/varieties/heritage/Egremont Russet.md': lines('Egremont Russet', 'Nutty, dry, best eaten in October.'),
    'journal/2026/2026-11-14.md': lines('Friday 14 November', 'Raked the leaves under the walnut. Cold, clear.'),
    'journal/2026/2026-11-15.md': lines('Saturday 15 November', 'Seed swap planning with Marek.'),
    'journal/2026/2026-11-16.md': lines('Sunday 16 November', 'Rain all day. Read Bunyard.'),
    'journal/2026/2026-11-17.md': lines('Monday 17 November', 'Started the [[Pruning plan]]; the Bramley first.'),
    'journal/2026/2026-11-18.md': lines('Tuesday 18 November', 'Frost forecast for Thursday.'),
    'journal/2026/october/2026-10-03.md': lines('Friday 3 October', 'Soil samples sent off.'),
    'journal/2026/october/2026-10-11.md': lines('Saturday 11 October', 'Picked the last of the Egremonts.'),
    'journal/2026/october/2026-10-25.md': lines('Saturday 25 October', 'Clocks back. Dark by five.'),
    'writing/Outline for the book.md': lines('Outline for the book', '1. The orchard as it was\n2. Winter work\n3. Grafting\n4. The long view'),
    'writing/Notes from Ruth.md': lines('Notes from Ruth', 'She read the [[Pruning plan]] and wants the ladder section first.'),
    'writing/essay drafts/On grafting.md': lines('On grafting', 'A graft is a promise that two plants will agree.'),
    'writing/essay drafts/Winter work.md': lines('Winter work', 'The orchard in January looks finished. It is not.'),
    'writing/essay drafts/The long view.md': lines('The long view', 'You plant pears for your heirs.'),
    'writing/research/Grafting methods.md': lines('Grafting methods', 'Whip and tongue, cleft, chip budding. See [[Rootstocks]].'),
    'writing/research/Rootstocks.md': lines('Rootstocks', 'M27, M9, MM106, MM111, M25: from dwarfing to vigorous.'),
    'writing/research/Frost dates.md': lines('Frost dates', 'Last frost around 20 April; first around 25 October.'),
    'writing/research/sources/Bunyard 1920.md': lines('Bunyard 1920', '*A Handbook of Hardy Fruits*.'),
    'writing/research/sources/Hogg 1884.md': lines('Hogg 1884', '*The Fruit Manual*, fifth edition.'),
    'people/Ruth.md': lines('Ruth', 'Allotment secretary. Reads everything.'),
    'people/Marek.md': lines('Marek', 'Grafts anything onto anything.'),
    'people/Ines.md': lines('Ines', 'Hedgerow nursery.'),
    'meetings/2026-11-10 allotment committee.md': lines('Allotment committee, 10 November', 'Shed repairs; the water rate.'),
    'meetings/2026-11-17 planting day.md': lines('Planting day, 17 November', 'Agreed to follow the [[Pruning plan]] for the shared trees.'),
    'templates/Daily.md': lines('{{date}}', '- '),
    'recipes/Apple chutney.md': lines('Apple chutney', '1 kg Bramleys, 500 g onions, 400 g sugar, 500 ml cider vinegar.'),
}

// Two threads on the main note, one with a reply; reactions on both.
// Written as the demo writes its own seeds (App.tsx): a comment is a
// document whose first line embeds the passage it is about.
const thread = 'comments/garden/Pruning plan'
export const comments = {
    [`${thread}/ruth 2026-11-17 09.12.md`]: '![[Pruning plan#:~:text=Take%20each%20leader%20back%20by%20a%20third]]\n\nA third feels like a lot for a tree this old. Could we do a quarter this year and the rest next winter?\n',
    [`${thread}/theo 2026-11-17 09.40.md`]: '![[comments/garden/Pruning plan/ruth 2026-11-17 09.12#:~:text=Could%20we%20do%20a%20quarter]]\n\nGood idea. A quarter this year, and we look again in February.\n',
    [`${thread}/marek 2026-11-17 14.05.md`]: '![[Pruning plan#:~:text=Vigorous%20and%20triploid]]\n\nIt is triploid, so the pollinators have to flower at the same time. Worth checking the group.\n',
    [`${thread}/marek.reactions.jsonl`]:
        '{"at":"2026-11-17T09:41:00Z","doc":"comments/garden/Pruning plan/theo 2026-11-17 09.40.md","ref":null,"emoji":"👍"}\n',
    [`${thread}/ruth.reactions.jsonl`]:
        '{"at":"2026-11-17T09:45:00Z","doc":"comments/garden/Pruning plan/theo 2026-11-17 09.40.md","ref":null,"emoji":"👍"}\n{"at":"2026-11-17T14:20:00Z","doc":"comments/garden/Pruning plan/marek 2026-11-17 14.05.md","ref":null,"emoji":"🌱"}\n',
}

// The main note's day of edits: each a version written at its time
// (Playwright's clock), so the history panel has a day to show. Each is
// the note as it stood then; the last is `main` itself.
export const day = [
    ['2026-11-17T08:05:00', main.split('## The young trees')[0]],
    ['2026-11-17T09:50:00', main.split('## Tools and timing')[0].replace('Take each leader back by a third', 'Take each leader back by a quarter')],
    ['2026-11-17T11:20:00', main.split('## Open questions')[0]],
    ['2026-11-17T14:35:00', main.replace('Marek thinks so;', 'Marek thinks so, Ruth does not;')],
    ['2026-11-17T17:10:00', main],
]
