# Third-party notices

INVICTUS source is governed by the proprietary [LICENSE](../../LICENSE). That does not replace the licenses or
attribution requirements of dependencies, bundled assets, or fonts.

## Vela charts

The frontend uses `@luxalgo/vela`, developed by LuxAlgo, under Apache License 2.0.
Readable copies are retained as [licenses/LICENSE](licenses/LICENSE) and
[licenses/Vela-NOTICE.txt](licenses/Vela-NOTICE.txt). The Vela notice requires visible chart attribution;
preserve the library's attribution mark or the equivalent visible attribution described in that notice.

[patches/@luxalgo__vela@0.8.3.patch](../../patches/@luxalgo__vela@0.8.3.patch) adapts seconds-based timeframe parsing
and right-axis label sizing. The patch does not remove the attribution requirement.

## Fonts

- Inter: copyright the Inter Project Authors; [SIL Open Font License 1.1](licenses/Inter-OFL.txt).
- JetBrains Mono: copyright the JetBrains Mono Project Authors;
  [SIL Open Font License 1.1](licenses/JetBrainsMono-OFL.txt).

Font files are bundled locally under `src/app/fonts/`.

## Other dependencies and assets

The resolved dependency inventory is [pnpm-lock.yaml](../../pnpm-lock.yaml). Each package retains its own license;
its distributed notices remain authoritative. This file is a notice for bundled materials, not an exhaustive
license audit of the dependency graph.

Pool, protocol, chain, wallet, and token names and logos remain associated with their respective owners.
Their presence identifies the corresponding entity and does not imply endorsement or grant trademark rights.
Check the source and applicable rights before redistributing an asset.
