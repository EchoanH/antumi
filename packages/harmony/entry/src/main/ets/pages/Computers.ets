import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Computer } from '../session/computers';
import { ago } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor, statusText } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { IconButton, LargeTitle, RowIcon, TypeSize } from '../common/Ui';

@Builder
export function ComputersBuilder(name: string, param: Object) {
  ComputersPage()
}

// Every computer this phone paired with: the one it is on, the others to switch to, and a way to
// pair another.
@Component
struct ComputersPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State version: number = 0;
  @State now: number = Date.now();
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private pick(computer: Computer): void {
    const session = this.live();
    if (session.current !== computer.key || session.status !== 'online') session.connect(computer.key);
    if (this.pathStack !== null) this.pathStack.pop();
  }

  private subtitle(computer: Computer): ResourceStr {
    const session = this.live();
    if (session.current === computer.key) return statusText(session.status);
    if (computer.lastOnlineAt === null) return $r('app.string.never_online');
    return say('offline_since', ago(computer.lastOnlineAt, this.now));
  }

  @Builder
  Menu() {
    Row() {
      IconButton({ icon: $r('sys.symbol.plus'), label: say('pair_computer'), onTap: () => {
        if (this.pathStack !== null) this.pathStack.pushPathByName('pair', '');
      } })
    }
    .padding({ right: Space.md })
  }

  build() {
    NavDestination() {
      Scroll() {
        Column({ space: Space.lg }) {
          LargeTitle({ title: say('computers') })
          Column() {
            ForEach(this.live().computers, (computer: Computer, index: number) => {
              Column() {
                if (index > 0) {
                  Divider()
                    .color(this.colors.border)
                    .strokeWidth(0.5)
                    .margin({ left: 68 })
                }
                Row({ space: Space.md }) {
                  RowIcon({ icon: $r('sys.symbol.computer'),
                    tone: this.live().current === computer.key && this.live().status === 'online' ? 'accent' : 'muted' })
                  Column({ space: 3 }) {
                    Text(computer.name)
                      .fontSize(TypeSize.rowTitle)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.text)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    Text(this.subtitle(computer))
                      .fontSize(TypeSize.secondary)
                      .fontColor(this.live().current === computer.key && this.live().status === 'revoked' ? this.colors.danger : this.colors.textMuted)
                      .maxLines(1)
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                  Text(computer.access === 'operate' ? $r('app.string.access_operate') : $r('app.string.access_view'))
                    .fontSize(TypeSize.caption)
                    .fontColor(this.colors.text3)
                  SymbolGlyph($r('sys.symbol.chevron_right'))
                    .fontSize(16)
                    .fontColor([this.colors.text3])
                }
                .width('100%')
                .constraintSize({ minHeight: 64 })
                .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
              }
              .width('100%')
              .stateStyles({ pressed: { .backgroundColor(this.colors.raised) }, normal: { .backgroundColor(Color.Transparent) } })
              .onClick(() => this.pick(computer))
            }, (computer: Computer, index: number) => `${index}:${computer.key}:${computer.name}:${this.live().current === computer.key}:${this.live().status}`)
          }
          .width('100%')
          .borderRadius(Radius.lg)
          .backgroundColor(this.colors.surface)
          .border({ width: 0.5, color: this.colors.border })
          .clip(true)
        }
        .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.xxl })
      }
      .align(Alignment.Top)
      .height('100%')
    }
    .title('')
    .menus(this.Menu())
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
