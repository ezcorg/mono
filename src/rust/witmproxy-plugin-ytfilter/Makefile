.PHONY: all clean wasmsign
.DEFAULT_GOAL := all
.DELETE_ON_ERROR:

# wasmsign2 0.3, whose keygen takes -a: the keys below are SLH-DSA, a
# post-quantum signature the host verifies as it does Ed25519, whatever a
# later wasmsign2 makes by default.
wasmsign:
	@wasmsign2 --version 2>/dev/null | grep -q '^wasmsign2-cli 0\.3\.' || cargo install --locked wasmsign2-cli@0.3.1

# Grouped target (&:): one keygen writes both files, so losing either regenerates
# the pair. As separate rules a deleted key.public is never rebuilt while
# key.secret survives, and the build then fails on include_bytes!.
#
# Order-only (|) so the tool check never marks the keys stale. As a plain
# prerequisite it regenerates the keypair on every build, and since the public
# key is compiled into the component, that changes the plugin's identity.
key.secret key.public &: | wasmsign
	wasmsign2 keygen -a slh-dsa-sha2-128s --public-key key.public --secret-key key.secret

all: key.secret key.public
	cargo build --release --target wasm32-wasip2
	wasmsign2 sign -i ../../../target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.wasm -o ../../../target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm -k key.secret
	cp ../../../target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm ../../../src/wasm/witmproxy_plugin_ytfilter.signed.wasm

clean:
	cargo clean -p witmproxy-plugin-ytfilter --target wasm32-wasip2
