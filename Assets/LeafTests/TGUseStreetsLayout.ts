/** Utility (not a check): store the Streets layout so the next scenarios run in it (the setting persists). */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep} from "Leaf.lspkg/Utils/common/Utils"
import {getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

@component
export class TGUseStreetsLayout extends Scenario {
  async run(): Promise<void> {
    await sleep(1000)
    const main = getMain()
    await waitForMainStarted(main)
    main.getViews().applySettings({layout: "streets"})
    print("[TG-LEAF] layout stored: streets")
  }
}
