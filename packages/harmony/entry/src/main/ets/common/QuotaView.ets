import { AgentUsage, UsageWindow, percentText, resetText, stale, tightestWindow, usageLevel, usedText, windowName } from '../model/usage';
import { agentName, ago } from '../model/conversation';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { LOCKED_KEY } from '../platform/AppLock';

interface Shown {
  usage: AgentUsage;
  window: UsageWindow;
}

// Yellow from 60% used, red from 80%, as on the desktop.
function toneOf(usedPercent: number, normal: string, colors: PaletteColors): string {
  const level = usageLevel(usedPercent);
  return level === 'critical' ? colors.danger : level === 'warning' ? colors.waiting : normal;
}

// One chip per agent, its tightest window; tapped, every window of every agent in a sheet.
@Component
export struct QuotaStrip {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @Prop usage: AgentUsage[] = [];
  @Prop now: number = Date.now();
  @State open: boolean = false;

  private shown(): Shown[] {
    const out: Shown[] = [];
    for (const each of this.usage) {
      const window = tightestWindow(each, this.now);
      if (window !== null) out.push({ usage: each, window: window });
    }
    return out;
  }

  @Builder
  WindowRow(window: UsageWindow) {
    Column({ space: 6 }) {
      Row({ space: Space.sm }) {
        Text(windowName(window))
          .fontSize(14)
          .fontColor(this.colors.text)
        Text(resetText(window, this.now, false).length > 0 ? `· ${resetText(window, this.now, false)}` : '')
          .fontSize(13)
          .fontColor(this.colors.text3)
          .maxLines(1)
          .layoutWeight(1)
        Text(usedText(window))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(toneOf(window.usedPercent, this.colors.text, this.colors))
      }
      .width('100%')
      Progress({ value: Math.min(100, Math.max(2, window.usedPercent)), total: 100, type: ProgressType.Linear })
        .color(toneOf(window.usedPercent, this.colors.success, this.colors))
        .backgroundColor(this.colors.raised)
        .style({ strokeWidth: 5 })
        .width('100%')
    }
    .width('100%')
  }

  @Builder
  Cards() {
    Scroll() {
      Column({ space: Space.md }) {
        ForEach(this.usage.filter((each: AgentUsage) => each.status !== 'signed-out' && each.windows.length > 0), (each: AgentUsage) => {
          Column({ space: Space.md }) {
            Row({ space: Space.sm }) {
              Text(agentName(each.agent))
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.text)
              Text(each.plan ?? '')
                .fontSize(13)
                .fontColor(this.colors.textMuted)
                .maxLines(1)
                .layoutWeight(1)
              if (stale(each, this.now)) {
                Text(say('quota_updated', ago(each.updatedAt, this.now)))
                  .fontSize(12)
                  .fontColor(this.colors.text3)
              }
            }
            .width('100%')
            ForEach(each.windows, (window: UsageWindow) => {
              this.WindowRow(window)
            }, (window: UsageWindow) => `${window.kind}:${window.model ?? ''}:${window.usedPercent}:${window.resetsAt ?? ''}`)
          }
          .padding(Space.lg)
          .borderRadius(Radius.lg)
          .backgroundColor(this.colors.surface)
        }, (each: AgentUsage) => `${each.agent}:${each.account}:${each.updatedAt}`)
      }
      .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
    }
    .backgroundColor(this.colors.bg)
  }

  build() {
    if (this.shown().length > 0) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.shown(), (each: Shown) => {
          Row({ space: 5 }) {
            Text(agentName(each.usage.agent))
              .fontSize(12)
              .fontColor(this.colors.textMuted)
              .maxLines(1)
            Text(percentText(each.window))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(toneOf(each.window.usedPercent, this.colors.text, this.colors))
            if (resetText(each.window, this.now, true).length > 0) {
              Text(`· ${resetText(each.window, this.now, true)}`)
                .fontSize(12)
                .fontColor(this.colors.textMuted)
                .maxLines(1)
            }
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .margin({ right: Space.sm, bottom: Space.xs })
          .borderRadius(Radius.pill)
          .backgroundColor(this.colors.raised)
        }, (each: Shown) => `${each.usage.agent}:${each.usage.account}:${each.window.kind}:${each.window.usedPercent}:${each.window.resetsAt ?? ''}:${this.now}`)
      }
      .width('100%')
      .accessibilityGroup(true)
      .accessibilityText($r('app.string.quota'))
      .onClick(() => {
        this.open = true;
      })
      .bindSheet(this.open && !this.locked, this.Cards(), {
        height: SheetSize.MEDIUM,
        title: { title: $r('app.string.quota') },
        backgroundColor: this.colors.bg,
        onDisappear: () => {
          this.open = false;
        }
      })
    }
  }
}
