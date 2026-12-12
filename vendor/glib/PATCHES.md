# GLib 0.18 security backport

This is the published `glib` 0.18.5 crate under its original MIT license.
`UPSTREAM.json` records its archive checksum and original file hashes. Registry
bookkeeping and the unused standalone lockfile are omitted.

`src/variant_iter.rs` applies the upstream two-line fix for
[RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html): the
pointer populated by `g_variant_get_child` is mutable and passed as `&mut p`.
This is the fix in [gtk-rs-core #1343](https://github.com/gtk-rs/gtk-rs-core/pull/1343),
also backported by Debian in `rust-glib-0.18` 0.18.5-7.

The Editor and Player use GTK 0.19 and upstream GLib 0.22.11, which includes
the iterator fix. Neither app links this older backport.

Run the optimized regression against the GLib release used by both apps.

```sh
cargo test --manifest-path vendor/glib/tests/security/Cargo.toml --locked --release
```

`npm run test:native-patches` verifies the original files and exact backport,
then checks that both app locks and the regression suite use the same upstream
release and checksum.
