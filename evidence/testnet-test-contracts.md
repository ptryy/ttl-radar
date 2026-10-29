# Testnet test contracts

Deployed on 29 October 2026 by `scripts/deploy-test-contracts.sh` from `examples/test-contract`. Each contract holds 450 persistent entries plus its instance entry. Nothing extends their TTL, so they archive when the minimum persistent TTL (120,960 ledgers, about 7 days) runs out.

Deployer account: `GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ`

Wasm hash: `389d2b1a96bc2c6117cad6e9bb6372d945619eeac5361a4ffa7774b9f3e4953a`

## Contracts

| Name | Contract ID | Entries | Value sizes | Entry bytes (XDR) | Live until ledger |
|---|---|---|---|---|---|
| mixed-a | `CACMNZBRXBK4ZSP5ARZAIRFANQ3NRMQUJQQNNLFGEJ3FKQ2U5NFU2NL6` | 450 + instance | 32 to 512 bytes, 50 of each of 9 sizes | 125,296 | 5,573,270 to 5,573,289 |
| mixed-b | `CAKZQREPH5K56462DU63NORTOKQE5EXEUXGT3LR5RSWN3RASSKJ66S25` | 450 + instance | same as mixed-a | 125,296 | 5,573,291 to 5,573,309 |
| mixed-c | `CB4BNAERBJJVFTR4TV2CAXN3ZVVEFVNKD5WYGA7IDXMMUGMONAGCJSEM` | 450 + instance | same as mixed-a | 125,296 | 5,573,311 to 5,573,330 |
| heavy-d | `CCW34AQSWVBWDBH46ZEMJUV34XWRMZSNV7IK5DMH5TAOWTFUJJAGOVYO` | 450 + instance | 80 of 2,500 bytes, 370 of 64 bytes | 263,376 | 5,573,331 to 5,573,344 |

Keys are `Item(0)` to `Item(449)` (a `Vec` of the symbol `Item` and a `u32`). The latest ledger at the check was 5,452,397 (29 October 2026, 14:53 UTC). At about 5 seconds per ledger, the last entry archives near 5 November 2026, 15:00 UTC.

Each contract has more archived state than one transaction can restore: 451 entries against a limit of 200 disk read entries and 200 written entries per transaction. In heavy-d the first 200 keys alone hold more than 132,096 bytes, so a split by count only would fail.

## Transactions

All transactions returned `SUCCESS`.

| # | Ledger | Action | Hash |
|---|---|---|---|
| 1 | 5452309 | upload wasm | [`4cfd887eed74d7233d62edf798ec9ab56bb5329fbe40b6eb82f038bfcdcfe1e8`](https://stellar.expert/explorer/testnet/tx/4cfd887eed74d7233d62edf798ec9ab56bb5329fbe40b6eb82f038bfcdcfe1e8) |
| 2 | 5452311 | deploy mixed-a | [`c6f73579a0620157249b74584ddd5ef4420c345a13087e5c589447313433327e`](https://stellar.expert/explorer/testnet/tx/c6f73579a0620157249b74584ddd5ef4420c345a13087e5c589447313433327e) |
| 3 | 5452313 | fill mixed-a start=0 count=50 size=32 | [`1f6f57e3227a57876b697bbacb4a15fe22997008a9e3e01ab971dc43f67a8b78`](https://stellar.expert/explorer/testnet/tx/1f6f57e3227a57876b697bbacb4a15fe22997008a9e3e01ab971dc43f67a8b78) |
| 4 | 5452315 | fill mixed-a start=50 count=50 size=64 | [`81cdda10ae7c20fa098751d20a669739ae876a025c9b1be6df593c5bd665d600`](https://stellar.expert/explorer/testnet/tx/81cdda10ae7c20fa098751d20a669739ae876a025c9b1be6df593c5bd665d600) |
| 5 | 5452317 | fill mixed-a start=100 count=50 size=128 | [`96d1aea38ceffd567699b3ee6a64eba34ed800503ef50ebe3407d2ce80fa0e75`](https://stellar.expert/explorer/testnet/tx/96d1aea38ceffd567699b3ee6a64eba34ed800503ef50ebe3407d2ce80fa0e75) |
| 6 | 5452319 | fill mixed-a start=150 count=50 size=256 | [`6ad9c6d301e1e79e941b026dc2defcfdcf585aa476a954ddda9d5dee6d25f29c`](https://stellar.expert/explorer/testnet/tx/6ad9c6d301e1e79e941b026dc2defcfdcf585aa476a954ddda9d5dee6d25f29c) |
| 7 | 5452321 | fill mixed-a start=200 count=50 size=512 | [`609ccda08f63983ab2b5961db370f437f4fa1125d1576915d9aa4f55ec51c0f7`](https://stellar.expert/explorer/testnet/tx/609ccda08f63983ab2b5961db370f437f4fa1125d1576915d9aa4f55ec51c0f7) |
| 8 | 5452323 | fill mixed-a start=250 count=50 size=96 | [`e2444a7bd5905caaf6cf3cca1b51d908c3f84645418709f3a1346435757e1579`](https://stellar.expert/explorer/testnet/tx/e2444a7bd5905caaf6cf3cca1b51d908c3f84645418709f3a1346435757e1579) |
| 9 | 5452325 | fill mixed-a start=300 count=50 size=192 | [`58ab1df4cca3532af6466015ab265568baf62973769cf410a647a4c5e379a049`](https://stellar.expert/explorer/testnet/tx/58ab1df4cca3532af6466015ab265568baf62973769cf410a647a4c5e379a049) |
| 10 | 5452327 | fill mixed-a start=350 count=50 size=384 | [`addba2d7c4c499b3221cb332548874c1ffdc342d9683bee0d781e801738ae6ab`](https://stellar.expert/explorer/testnet/tx/addba2d7c4c499b3221cb332548874c1ffdc342d9683bee0d781e801738ae6ab) |
| 11 | 5452330 | fill mixed-a start=400 count=50 size=48 | [`a2bed95079de745d0e8849a96ee817aa34d55eb8b72e7dd6d44cccd8ed3d75a4`](https://stellar.expert/explorer/testnet/tx/a2bed95079de745d0e8849a96ee817aa34d55eb8b72e7dd6d44cccd8ed3d75a4) |
| 12 | 5452332 | deploy mixed-b | [`26887e0d9c315cd30fc791c805003ab0d56cf08d66d9469bfa9ce7af7719f4db`](https://stellar.expert/explorer/testnet/tx/26887e0d9c315cd30fc791c805003ab0d56cf08d66d9469bfa9ce7af7719f4db) |
| 13 | 5452334 | fill mixed-b start=0 count=50 size=32 | [`4f58c89680eed5d56db30c3514d8d4d0e5d61725ccc08dd92a21fb20418f94d4`](https://stellar.expert/explorer/testnet/tx/4f58c89680eed5d56db30c3514d8d4d0e5d61725ccc08dd92a21fb20418f94d4) |
| 14 | 5452336 | fill mixed-b start=50 count=50 size=64 | [`03d08a5a5f30d8485ad80068c147e435516508a9e7ba9e991c9169497ea93686`](https://stellar.expert/explorer/testnet/tx/03d08a5a5f30d8485ad80068c147e435516508a9e7ba9e991c9169497ea93686) |
| 15 | 5452338 | fill mixed-b start=100 count=50 size=128 | [`ad422f1d91a1a4f525eac1cc2b36e4895f6099fe38349851342175f589532382`](https://stellar.expert/explorer/testnet/tx/ad422f1d91a1a4f525eac1cc2b36e4895f6099fe38349851342175f589532382) |
| 16 | 5452340 | fill mixed-b start=150 count=50 size=256 | [`5177fd7efb9f3b384e08357646b0cb421c536fd29ecb93574b97f776293089d6`](https://stellar.expert/explorer/testnet/tx/5177fd7efb9f3b384e08357646b0cb421c536fd29ecb93574b97f776293089d6) |
| 17 | 5452342 | fill mixed-b start=200 count=50 size=512 | [`52a405664982790e1687cac4e13b73dd072d4bff2a88ab8b6d15edf6e54c5cf3`](https://stellar.expert/explorer/testnet/tx/52a405664982790e1687cac4e13b73dd072d4bff2a88ab8b6d15edf6e54c5cf3) |
| 18 | 5452344 | fill mixed-b start=250 count=50 size=96 | [`56aa44097907f8f94ddd57dd174d4726afa0f7fc12b39cbb980e0e080de8a93f`](https://stellar.expert/explorer/testnet/tx/56aa44097907f8f94ddd57dd174d4726afa0f7fc12b39cbb980e0e080de8a93f) |
| 19 | 5452346 | fill mixed-b start=300 count=50 size=192 | [`35cbfafbb776b42c9b4a25aa6aacf37c9295375dd6ed5e4c6e1f87baaae6ec15`](https://stellar.expert/explorer/testnet/tx/35cbfafbb776b42c9b4a25aa6aacf37c9295375dd6ed5e4c6e1f87baaae6ec15) |
| 20 | 5452348 | fill mixed-b start=350 count=50 size=384 | [`007f8cf54d2f5b88dc56420d676413bbe9a68c2a9f73b320eb9cdef290daaf71`](https://stellar.expert/explorer/testnet/tx/007f8cf54d2f5b88dc56420d676413bbe9a68c2a9f73b320eb9cdef290daaf71) |
| 21 | 5452350 | fill mixed-b start=400 count=50 size=48 | [`c8ae728eed789b00f56cfd15e9b7cbd7d03545dd3632763d028c1346b0ad6ec1`](https://stellar.expert/explorer/testnet/tx/c8ae728eed789b00f56cfd15e9b7cbd7d03545dd3632763d028c1346b0ad6ec1) |
| 22 | 5452352 | deploy mixed-c | [`994d4a53e8d89ac4f2f968abaaf4dc11ef6b31e84f009f6a068b8981c419297e`](https://stellar.expert/explorer/testnet/tx/994d4a53e8d89ac4f2f968abaaf4dc11ef6b31e84f009f6a068b8981c419297e) |
| 23 | 5452354 | fill mixed-c start=0 count=50 size=32 | [`c962567ccdb198b6cb13f824ba9970cdb9f9c1814e39227d9da956aa0feef1e2`](https://stellar.expert/explorer/testnet/tx/c962567ccdb198b6cb13f824ba9970cdb9f9c1814e39227d9da956aa0feef1e2) |
| 24 | 5452356 | fill mixed-c start=50 count=50 size=64 | [`d8705a4d489a283a257e6d70d2b43d5d37de7a31385a5fcb05fa12e29e0f953e`](https://stellar.expert/explorer/testnet/tx/d8705a4d489a283a257e6d70d2b43d5d37de7a31385a5fcb05fa12e29e0f953e) |
| 25 | 5452358 | fill mixed-c start=100 count=50 size=128 | [`8c7aa77f827862884c0c04633d20760abfc4151af46ffad624e1fd7b693c1329`](https://stellar.expert/explorer/testnet/tx/8c7aa77f827862884c0c04633d20760abfc4151af46ffad624e1fd7b693c1329) |
| 26 | 5452360 | fill mixed-c start=150 count=50 size=256 | [`16a3412f82f7cbfd8d23817547f5c7b82161229b1a09a6048770ebef3ebeb1a7`](https://stellar.expert/explorer/testnet/tx/16a3412f82f7cbfd8d23817547f5c7b82161229b1a09a6048770ebef3ebeb1a7) |
| 27 | 5452363 | fill mixed-c start=200 count=50 size=512 | [`98f382954f4fb1c3c40095b9fb2c5eba84eee740d50badb49b20fc06e79132e2`](https://stellar.expert/explorer/testnet/tx/98f382954f4fb1c3c40095b9fb2c5eba84eee740d50badb49b20fc06e79132e2) |
| 28 | 5452365 | fill mixed-c start=250 count=50 size=96 | [`b806976827acdbea8e59c24dfa0aef7051614b670374df9abf8a6a34a8bece5c`](https://stellar.expert/explorer/testnet/tx/b806976827acdbea8e59c24dfa0aef7051614b670374df9abf8a6a34a8bece5c) |
| 29 | 5452367 | fill mixed-c start=300 count=50 size=192 | [`3490a0e48fcea8d5a17c9de6789668473264978b453ce816bc7156fdfaa01c9d`](https://stellar.expert/explorer/testnet/tx/3490a0e48fcea8d5a17c9de6789668473264978b453ce816bc7156fdfaa01c9d) |
| 30 | 5452369 | fill mixed-c start=350 count=50 size=384 | [`a879b4cf371d6edf0f00cca79e6cccdd20f373b986b270ee9d1550961a882c9b`](https://stellar.expert/explorer/testnet/tx/a879b4cf371d6edf0f00cca79e6cccdd20f373b986b270ee9d1550961a882c9b) |
| 31 | 5452371 | fill mixed-c start=400 count=50 size=48 | [`dc0e0e6554b5498006fa84a3a728d2d9af367221cb84430f44124786230b5b2c`](https://stellar.expert/explorer/testnet/tx/dc0e0e6554b5498006fa84a3a728d2d9af367221cb84430f44124786230b5b2c) |
| 32 | 5452372 | deploy heavy-d | [`60fd114a3404b6856d3dde4b2ab8cda66e03e89f995f6d82d91d407ac44c24af`](https://stellar.expert/explorer/testnet/tx/60fd114a3404b6856d3dde4b2ab8cda66e03e89f995f6d82d91d407ac44c24af) |
| 33 | 5452374 | fill heavy-d start=0 count=40 size=2500 | [`2a0cd165464dfea20e885c2e91e783c90ea72c792c73c51099a3c0845c382580`](https://stellar.expert/explorer/testnet/tx/2a0cd165464dfea20e885c2e91e783c90ea72c792c73c51099a3c0845c382580) |
| 34 | 5452377 | fill heavy-d start=40 count=40 size=2500 | [`9183ec3a45d6f6cee2f754bc1e51d6f8e904d7a3068e3e11d4df7653c45fbe56`](https://stellar.expert/explorer/testnet/tx/9183ec3a45d6f6cee2f754bc1e51d6f8e904d7a3068e3e11d4df7653c45fbe56) |
| 35 | 5452381 | fill heavy-d start=80 count=185 size=64 | [`3370c4830d4be0cad36c2a99c65ee1f28511534777e58ef15c8e5a7ff310d0d8`](https://stellar.expert/explorer/testnet/tx/3370c4830d4be0cad36c2a99c65ee1f28511534777e58ef15c8e5a7ff310d0d8) |
| 36 | 5452385 | fill heavy-d start=265 count=185 size=64 | [`921f6e0d0191f7202d4ca5fc14cfd3247d58f3980cab16cbd9366fd2f6b61a0a`](https://stellar.expert/explorer/testnet/tx/921f6e0d0191f7202d4ca5fc14cfd3247d58f3980cab16cbd9366fd2f6b61a0a) |
