import {scenariosIndex} from "Leaf.lspkg/Scenarios/decorator/ScenarioIndexDecorator"
import {ScenarioMetadata} from "Leaf.lspkg/Scenarios/scenario/ScenarioMetadata"
import {TGReadCityScenario} from "./TGReadCityScenario"
import {TGLookAwayFadeScenario} from "./TGLookAwayScenarios"
import {TGLookAwayTurnScenario} from "./TGLookAwayTurnScenario"
import {TGResolveTwoClicksScenario} from "./TGResolveScenarios"
import {TGDismissCardScenario} from "./TGDismissCardScenario"
import {TGRepoCityScenario} from "./TGRepoCityScenario"
import {TGWorkerLeavesScenario} from "./TGWorkerLeavesScenario"
import {TGOwnWordsScenario} from "./TGOwnWordsScenario"
import {TGAgentCardScenario} from "./TGAgentCardScenario"
import {TGColorFromRoomScenario} from "./TGColorFromRoomScenario"
import {TGLiveColorLoopScenario} from "./TGLiveColorLoopScenario"
import {TGGitAndArchitectureScenario} from "./TGGitAndArchitectureScenario"
import {TGEffectsAndSettingsScenario} from "./TGEffectsAndSettingsScenario"
import {TGEffectsShowcaseScenario} from "./TGEffectsShowcaseScenario"
import {TGReplayCuesScenario} from "./TGReplayCuesScenario"
import {TGThemeScenario} from "./TGThemeScenario"
import {TGThemeShowcaseScenario} from "./TGThemeShowcaseScenario"
import {TGPedestalScenario} from "./TGPedestalScenario"
import {TGLivePedestalScenario} from "./TGLivePedestalScenario"
import {TGLiveShowAgentScenario} from "./TGLiveShowAgentScenario"
import {TGShowAgentScenario} from "./TGShowAgentScenario"
import {ShowAgentReviewShowcase} from "./TGShowAgentReviewShowcase"
import {TGLayoutShowcaseScenario} from "./TGLayoutShowcaseScenario"
import {TGStreetsLayoutScenario} from "./TGStreetsLayoutScenario"
import {TGRadialMenuScenario} from "./TGRadialMenuScenario"
import {TGMenuShowcaseScenario} from "./TGMenuShowcaseScenario"
import {TGTalkToAgentScenario} from "./TGTalkToAgentScenario"
import {TGTalkShowcaseScenario} from "./TGTalkShowcaseScenario"
import {TGPedestalHandleScenario} from "./TGPedestalHandleScenario"
import {TGArchitectureModelScenario} from "./TGArchitectureModelScenario"
import {TGArchitectureShowcaseScenario} from "./TGArchitectureShowcaseScenario"
import {TGEnlargedAndMoveScenario} from "./TGEnlargedAndMoveScenario"
import {TGEnlargedShowcaseScenario} from "./TGEnlargedShowcaseScenario"
import {TGSiteShotsShowcase} from "./TGSiteShotsShowcase"

@component
export class LeafIndex extends BaseScriptComponent {
  @scenariosIndex
  static scenariosIndex: ScenarioMetadata[] = [
    {id: "c1-read-city", typename: TGReadCityScenario.getTypeName()},
    {id: "c2a-look-away-arrow-fades", typename: TGLookAwayFadeScenario.getTypeName()},
    {id: "c2b-look-away-turn-to-city", typename: TGLookAwayTurnScenario.getTypeName()},
    {id: "c3-resolve-two-clicks", typename: TGResolveTwoClicksScenario.getTypeName()},
    {id: "c3-dismiss-card-bubble-returns", typename: TGDismissCardScenario.getTypeName()},
    {id: "c4-repo-city-stable-plots", typename: TGRepoCityScenario.getTypeName()},
    {id: "c5-finished-worker-leaves", typename: TGWorkerLeavesScenario.getTypeName()},
    {id: "c6-answer-in-own-words", typename: TGOwnWordsScenario.getTypeName()},
    {id: "c7-agent-card-and-chips", typename: TGAgentCardScenario.getTypeName()},
    {id: "c8-color-from-room", typename: TGColorFromRoomScenario.getTypeName()},
    {id: "c9-git-and-architecture", typename: TGGitAndArchitectureScenario.getTypeName()},
    {id: "c10-effects-and-settings", typename: TGEffectsAndSettingsScenario.getTypeName()},
    {id: "c11-themes", typename: TGThemeScenario.getTypeName()},
    {id: "c12-pedestal", typename: TGPedestalScenario.getTypeName()},
    {id: "c13-replay-cues", typename: TGReplayCuesScenario.getTypeName()},
    {id: "c14-show-agent", typename: TGShowAgentScenario.getTypeName()},
    {id: "c15-streets-layout", typename: TGStreetsLayoutScenario.getTypeName()},
    {id: "c16-radial-menu", typename: TGRadialMenuScenario.getTypeName()},
    {id: "c18-talk-to-agent", typename: TGTalkToAgentScenario.getTypeName()},
    {id: "c19-pedestal-handle", typename: TGPedestalHandleScenario.getTypeName()},
    {id: "c17-architecture-model", typename: TGArchitectureModelScenario.getTypeName()},
    {id: "c20-enlarged-and-move", typename: TGEnlargedAndMoveScenario.getTypeName()},
    {id: "live-color-to-website", typename: TGLiveColorLoopScenario.getTypeName()},
    {id: "live-pedestal", typename: TGLivePedestalScenario.getTypeName()},
    {id: "live-show-agent", typename: TGLiveShowAgentScenario.getTypeName()},
    {id: "show-effects", typename: TGEffectsShowcaseScenario.getTypeName()},
    {id: "show-theme", typename: TGThemeShowcaseScenario.getTypeName()},
    {id: "show-agent-review", typename: ShowAgentReviewShowcase.getTypeName()},
    {id: "show-layout", typename: TGLayoutShowcaseScenario.getTypeName()},
    {id: "show-menu", typename: TGMenuShowcaseScenario.getTypeName()},
    {id: "show-talk", typename: TGTalkShowcaseScenario.getTypeName()},
    {id: "show-architecture", typename: TGArchitectureShowcaseScenario.getTypeName()},
    {id: "show-enlarged", typename: TGEnlargedShowcaseScenario.getTypeName()},
    {id: "show-site-shots", typename: TGSiteShotsShowcase.getTypeName()},
  ]
}
