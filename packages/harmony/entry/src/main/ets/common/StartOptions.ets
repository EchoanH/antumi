import { Session } from '../session/session';
import { StartModel, defaultModel, defaultStartMode, startModes } from '../model/start';
import { ModelProvider, agentTakesProviders, effortName, providerServes } from '../model/usage';
import { agentName } from '../model/conversation';
import { modeName } from '../model/chat-text';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { agentMark, colouredMark, hasAgentMark } from './Ui';

// What an agent starts with, held by the page that starts it: the provider, model, effort and
// mode picked, each falling back to the agent's own default.
@Observed
export class StartPick {
  agent: string | null = null;
  provider: string | null = null;
  models: StartModel[] | null = null;
  loading: boolean = false;
  model: string | null = null;
  effort: string | null = null;
  mode: string | null = null;

  shownModel(): StartModel | null {
    const models = this.models ?? [];
    return models.find((each: StartModel) => each.id === this.model) ?? defaultModel(models);
  }

  modes(): string[] {
    return this.agent === null ? [] : startModes(this.agent, this.shownModel());
  }

  shownMode(preferred: string | null): string {
    const modes = this.modes();
    if (this.mode !== null && modes.indexOf(this.mode) >= 0) return this.mode;
    if (preferred !== null && modes.indexOf(preferred) >= 0) return preferred;
    return this.agent === null ? 'ask' : defaultStartMode(this.agent, modes);
  }

  efforts(): string[] {
    const model = this.shownModel();
    return model === null ? [] : model.efforts;
  }

  // Sent only when picked: left out, the computer starts the agent's own.
  pickedModel(): string | null {
    const model = this.shownModel();
    return this.model !== null && model !== null && model.id === this.model ? this.model : null;
  }

  pickedEffort(): string | null {
    return this.effort !== null && this.efforts().indexOf(this.effort) >= 0 ? this.effort : null;
  }
}

interface ProviderOption {
  id: string | null;
  name: string;
}

// Loads the agent's models for the provider picked; a stale answer for another pick is dropped.
export async function loadModels(session: Session, pick: StartPick): Promise<void> {
  const agent = pick.agent;
  const provider = pick.provider;
  if (agent === null) return;
  pick.loading = true;
  const models = await session.agentModels(agent, provider);
  if (pick.agent !== agent || pick.provider !== provider) return;
  pick.models = models ?? [];
  pick.loading = false;
}

// The agents to choose from, one row of chips; the picked one stands out.
@Component
export struct AgentChips {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop agents: string[] = [];
  @Prop picked: string = '';
  onPick: (agent: string) => void = () => {};

  build() {
    Scroll() {
      Row({ space: Space.sm }) {
        ForEach(this.agents, (agent: string) => {
          Row({ space: 6 }) {
            if (hasAgentMark(agent)) {
              Image(agentMark(agent))
                .width(16)
                .height(16)
                .objectFit(ImageFit.Contain)
                .fillColor(colouredMark(agent) ? undefined : (agent === this.picked ? this.colors.accent : this.colors.text))
                .draggable(false)
            }
            Text(agentName(agent))
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(agent === this.picked ? this.colors.accent : this.colors.text)
          }
            .height(36)
            .padding({ left: Space.md, right: Space.md })
            .borderRadius(Radius.pill)
            .backgroundColor(agent === this.picked ? this.colors.accentSoft : this.colors.raised)
            .accessibilityGroup(true)
            .accessibilityText(agentName(agent))
            .accessibilityDescription(agent === this.picked ? say('current') : '')
            .onClick(() => this.onPick(agent))
        }, (agent: string) => `${agent}:${agent === this.picked}`)
      }
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .align(Alignment.Start)
    .width('100%')
  }
}

// The provider, mode, model and effort rows, each opening its choices in place.
@Component
export struct StartOptionsView {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @ObjectLink pick: StartPick;
  session: Session | null = null;
  // The mode a handoff carries over, where the agent offers it.
  preferredMode: string | null = null;
  @State choosing: string = '';

  private providers(): ModelProvider[] {
    const agent = this.pick.agent;
    if (agent === null || this.session === null) return [];
    return this.session.providers.filter((provider: ModelProvider) => providerServes(provider, agent));
  }

  private providerOptions(): ProviderOption[] {
    const out: ProviderOption[] = [{ id: null, name: say('own_configuration') }];
    for (const provider of this.providers()) out.push({ id: provider.id, name: provider.name });
    return out;
  }

  private showsProvider(): boolean {
    return this.session !== null && this.session.providersSupported() && this.pick.agent !== null && agentTakesProviders(this.pick.agent);
  }

  private providerName(): string {
    if (this.pick.provider === null) return say('own_configuration');
    const found = this.providers().find((provider: ModelProvider) => provider.id === this.pick.provider);
    return found !== undefined ? found.name : say('provider_unavailable');
  }

  private pickProvider(provider: string | null): void {
    this.pick.provider = provider;
    this.pick.model = null;
    this.pick.effort = null;
    this.pick.models = null;
    this.choosing = '';
    if (this.session !== null) loadModels(this.session, this.pick);
  }

  // What a row shows, read when it draws: a builder's arguments are taken once, so a value passed
  // in would not follow the models as they load.
  private shownValue(choosing: string): string {
    if (choosing === 'provider') return this.providerName();
    if (this.pick.agent === null) return '';
    if (choosing === 'mode') return modeName(this.pick.agent, this.pick.shownMode(this.preferredMode));
    if (choosing === 'model') {
      const model = this.pick.shownModel();
      return model !== null ? model.label : '…';
    }
    const effort = this.pick.pickedEffort();
    return effort !== null ? effortName(effort) : say('agent_default');
  }

  @Builder
  OptionRow(title: Resource, choosing: string) {
    Row({ space: Space.md }) {
      Text(title)
        .fontSize(16)
        .fontColor(this.colors.text)
      Text(this.shownValue(choosing))
        .fontSize(14)
        .fontColor(this.colors.textMuted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.End)
        .layoutWeight(1)
      SymbolGlyph($r(this.choosing === choosing ? 'sys.symbol.chevron_down' : 'sys.symbol.chevron_right'))
        .fontSize(14)
        .fontColor([this.colors.text3])
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    .onClick(() => {
      this.choosing = this.choosing === choosing ? '' : choosing;
    })
  }

  @Builder
  Choice(label: string, detail: string | null, chosen: boolean, action: () => void) {
    Row({ space: Space.md }) {
      Column({ space: 2 }) {
        Text(label)
          .fontSize(15)
          .fontColor(this.colors.text)
        if (detail !== null && detail.length > 0) {
          Text(detail)
            .fontSize(13)
            .fontColor(this.colors.textMuted)
            .maxLines(2)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (chosen) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(16)
          .fontColor([this.colors.accent])
      }
    }
    .width('100%')
    .padding({ left: Space.xl + Space.md, right: Space.lg, top: Space.sm, bottom: Space.sm })
    .backgroundColor(this.colors.raised)
    .accessibilityGroup(true)
    .accessibilityDescription(chosen ? say('current') : '')
    .onClick(action)
  }

  build() {
    Column({ space: Space.md }) {
      if (this.showsProvider()) {
        Column() {
          this.OptionRow($r('app.string.provider'), 'provider')
          if (this.choosing === 'provider') {
            ForEach(this.providerOptions(), (option: ProviderOption) => {
              this.Choice(option.name, null, option.id === this.pick.provider, () => this.pickProvider(option.id))
            }, (option: ProviderOption) => `${option.id ?? ''}:${this.pick.provider ?? ''}`)
          }
        }
        .borderRadius(Radius.lg)
        .clip(true)
        .backgroundColor(this.colors.surface)
      }
      if (this.pick.agent !== null) {
        Column() {
          this.OptionRow($r('app.string.permission_mode'), 'mode')
          if (this.choosing === 'mode') {
            ForEach(this.pick.modes(), (mode: string) => {
              this.Choice(modeName(this.pick.agent ?? '', mode), null, mode === this.pick.shownMode(this.preferredMode), () => {
                this.pick.mode = mode;
                this.choosing = '';
              })
            }, (mode: string) => `${mode}:${this.pick.shownMode(this.preferredMode)}`)
          }
          if (this.pick.loading || (this.pick.models ?? []).length > 0) {
            this.OptionRow($r('app.string.model'), 'model')
            if (this.choosing === 'model') {
              ForEach(this.pick.models ?? [], (model: StartModel) => {
                this.Choice(model.label, model.description, this.pick.shownModel() !== null && model.id === this.pick.shownModel()!.id, () => {
                  this.pick.model = model.id;
                  this.choosing = '';
                })
              }, (model: StartModel) => `${model.id}:${this.pick.model ?? ''}`)
            }
          }
          if (this.pick.efforts().length > 0) {
            this.OptionRow($r('app.string.effort'), 'effort')
            if (this.choosing === 'effort') {
              ForEach(this.pick.efforts(), (effort: string) => {
                this.Choice(effortName(effort), null, effort === this.pick.pickedEffort(), () => {
                  this.pick.effort = effort;
                  this.choosing = '';
                })
              }, (effort: string) => `${effort}:${this.pick.effort ?? ''}`)
            }
          }
        }
        .borderRadius(Radius.lg)
        .clip(true)
        .backgroundColor(this.colors.surface)
      }
    }
    .width('100%')
  }
}
