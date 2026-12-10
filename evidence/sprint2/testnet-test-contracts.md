# Testnet test contracts for sprint 2

Deployed on 10 December 2026 by `scripts/deploy-sprint2-contracts.sh` from `examples/test-contract`. The deploy log is `evidence/sprint2/deploy-testnet.log`. These two contracts serve the live tests of `extend` and `check`. The sprint 1 contracts are in `evidence/testnet-test-contracts.md`.

Deployer account: `GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ`

Wasm hash: `389d2b1a96bc2c6117cad6e9bb6372d945619eeac5361a4ffa7774b9f3e4953a`

## Purpose

- **extend-big** holds 600 persistent entries. One transaction can hold 400 entries in its footprint, so extending all 600 to one target needs at least 2 transactions. It tests that `extend` splits the work and that every entry ends with the target TTL. The value sizes are mixed, in 12 groups of 50 entries.
- **check-soon** holds 40 persistent entries of 64 bytes. Its instance and code were extended by 1,036,800 ledgers (about 60 days), but the data entries were not. They sit at the minimum persistent TTL of 120,960 ledgers (about 7 days), so they cross the warn and critical thresholds of `check` while the instance and code stay live.

## Contracts

| Name | Contract ID | Entries | Value sizes | Entry bytes (XDR) | Live until ledger |
|---|---|---|---|---|---|
| extend-big | `CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF` | 600 + instance | 32, 64, 128, 256, 512, 96, 192, 384, 48, 160, 320, 80 bytes, 50 of each in this order | 171,200 | 6,299,851 to 6,299,866 |
| check-soon | `CBTY5LMGV77MIZXFWPYVJCTXESPHCGP2TG5AB6GHAF3MYHCUKXCX6PLA` | 40 + instance | 64 bytes | 6,400 | 6,299,868 |

The entry bytes are the full ledger entry size of the data entries, read from the RPC with `readEntryStates` at ledger 6,178,925. All 640 data entries were live. The instance of extend-big is live until 6,299,850. The instance of check-soon is live until 7,215,710.

Keys are `Item(0)` to `Item(599)` for extend-big and `Item(0)` to `Item(39)` for check-soon (a `Vec` of the symbol `Item` and a `u32`). The key files are in `evidence/sprint2/keys/`. `scripts/sprint2-keys-and-state.mjs` writes them and prints the state again.

## When the entries archive

At about 5 seconds per ledger, the last data entry of both contracts archives near 17 December 2026, 15:56 UTC (ledger 6,299,868) if nobody extends it. The instance of extend-big archives about the same time. Both contracts run the same wasm, so they share one code entry. The last deploy transaction extended that code entry and the instance of check-soon, so both stay live until about 8 February 2027 (ledger 7,215,711).

## Transactions

All 17 transactions returned `SUCCESS`. The hashes are the `Signing transaction` lines of the log, in order, and each was checked with the RPC `getTransaction` call. The log has no hash for the wasm upload, because the wasm was already on testnet from sprint 1.

| # | Ledger | Action | Hash |
|---|---|---|---|
| 1 | 6178891 | deploy extend-big | [`ced375bc568bba2684fec82a77633916e154475296e73a33913e1435686672c1`](https://stellar.expert/explorer/testnet/tx/ced375bc568bba2684fec82a77633916e154475296e73a33913e1435686672c1) |
| 2 | 6178892 | fill extend-big start=0 count=50 size=32 | [`1119990a30c78a3f4ab6333d1032a2d6415f9296da5d14a9cd6cd8710fc4e802`](https://stellar.expert/explorer/testnet/tx/1119990a30c78a3f4ab6333d1032a2d6415f9296da5d14a9cd6cd8710fc4e802) |
| 3 | 6178893 | fill extend-big start=50 count=50 size=64 | [`901e13163ff97893d6f2dd8633b93fe718fe09f5e2d57559f0ee37d44e6cd1d0`](https://stellar.expert/explorer/testnet/tx/901e13163ff97893d6f2dd8633b93fe718fe09f5e2d57559f0ee37d44e6cd1d0) |
| 4 | 6178894 | fill extend-big start=100 count=50 size=128 | [`7651c62deeedc2350d5d8ae4a251bd77e2f2fe161c976d2726fb1d66513fff78`](https://stellar.expert/explorer/testnet/tx/7651c62deeedc2350d5d8ae4a251bd77e2f2fe161c976d2726fb1d66513fff78) |
| 5 | 6178896 | fill extend-big start=150 count=50 size=256 | [`ff446aa36fb7a6a6936fb7621ca1e1d462ddd8b80251d0fd5d31e3cc388ed552`](https://stellar.expert/explorer/testnet/tx/ff446aa36fb7a6a6936fb7621ca1e1d462ddd8b80251d0fd5d31e3cc388ed552) |
| 6 | 6178897 | fill extend-big start=200 count=50 size=512 | [`2811299145776b0c0b624a3c7fea8d89815e8626c6eb2a4b9544b374a5f8e55b`](https://stellar.expert/explorer/testnet/tx/2811299145776b0c0b624a3c7fea8d89815e8626c6eb2a4b9544b374a5f8e55b) |
| 7 | 6178898 | fill extend-big start=250 count=50 size=96 | [`1270f6707c423d5a7bb49aeb66632b353079c515fe1cf659466fb024c1fb0477`](https://stellar.expert/explorer/testnet/tx/1270f6707c423d5a7bb49aeb66632b353079c515fe1cf659466fb024c1fb0477) |
| 8 | 6178900 | fill extend-big start=300 count=50 size=192 | [`d9e43eb824740c167e79d77c330ca7c06aa82cf791b23532565553330d488c71`](https://stellar.expert/explorer/testnet/tx/d9e43eb824740c167e79d77c330ca7c06aa82cf791b23532565553330d488c71) |
| 9 | 6178901 | fill extend-big start=350 count=50 size=384 | [`608842eed204bc29789786071c67f62c159785853cb8cf8222154e2f5ade13c1`](https://stellar.expert/explorer/testnet/tx/608842eed204bc29789786071c67f62c159785853cb8cf8222154e2f5ade13c1) |
| 10 | 6178903 | fill extend-big start=400 count=50 size=48 | [`e28c8befa19dfc1a24b5dbcb2aa5def048640eabeac082c0a395539528db0a68`](https://stellar.expert/explorer/testnet/tx/e28c8befa19dfc1a24b5dbcb2aa5def048640eabeac082c0a395539528db0a68) |
| 11 | 6178904 | fill extend-big start=450 count=50 size=160 | [`62fcc47b88e4f28d75eaea9b187121e5b95ab30e0985214e59a1ef6fffdad67a`](https://stellar.expert/explorer/testnet/tx/62fcc47b88e4f28d75eaea9b187121e5b95ab30e0985214e59a1ef6fffdad67a) |
| 12 | 6178906 | fill extend-big start=500 count=50 size=320 | [`7213c2cf716c77917266a533d6876f0b693fefa461c123a4e7fe5a32e25fb693`](https://stellar.expert/explorer/testnet/tx/7213c2cf716c77917266a533d6876f0b693fefa461c123a4e7fe5a32e25fb693) |
| 13 | 6178907 | fill extend-big start=550 count=50 size=80 | [`de8e242d68ac9886ea1ee8f6451d2fb2d52e64e3062963493bf0d88f9f4110d0`](https://stellar.expert/explorer/testnet/tx/de8e242d68ac9886ea1ee8f6451d2fb2d52e64e3062963493bf0d88f9f4110d0) |
| 14 | 6178908 | deploy check-soon | [`6c8c8fe5efe7fe70ba07553756f7b0ed1248d63f88e2609fe1df05c4c66cf74e`](https://stellar.expert/explorer/testnet/tx/6c8c8fe5efe7fe70ba07553756f7b0ed1248d63f88e2609fe1df05c4c66cf74e) |
| 15 | 6178909 | fill check-soon start=0 count=40 size=64 | [`818d2737acfcfc18e9cd60bf9fd111ce18d3487a5f6ea945138c5eca3c4e3886`](https://stellar.expert/explorer/testnet/tx/818d2737acfcfc18e9cd60bf9fd111ce18d3487a5f6ea945138c5eca3c4e3886) |
| 16 | 6178910 | extend check-soon instance by 1,036,800 ledgers | [`a1316403d7095f3d1e82debbbedcf51dda0a6393ac958c2cab2dc860a84da7d8`](https://stellar.expert/explorer/testnet/tx/a1316403d7095f3d1e82debbbedcf51dda0a6393ac958c2cab2dc860a84da7d8) |
| 17 | 6178911 | extend check-soon code by 1,036,800 ledgers | [`a8aa2d47cae73090f9ecedc181f8d83711ad41ee1222ea1776da33c505fb7c18`](https://stellar.expert/explorer/testnet/tx/a8aa2d47cae73090f9ecedc181f8d83711ad41ee1222ea1776da33c505fb7c18) |
