import { common, bundleManager } from '@kit.AbilityKit';
import { promptAction } from '@kit.ArkUI';
import { Session } from '../session/session';
import { Computer } from '../session/computers';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { lockAvailable } from '../platform/AppLock';
import { MARKDOWN_KEY, MarkdownLook, PALETTE_KEY, Radius, Space, currentColors, currentMarkdown, showBackdrop, showMarkdownTheme, showPalette,
  showThemeMode } from '../common/Theme';
import { PALETTES, PaletteColors, THEME_MODES, paletteColors } from '../model/palettes';
import { BACKDROPS, BACKDROP_FITS, BACKDROP_MODES, BackdropPainting, BackdropSettings, backdropPainting, backdropSettingsOf } from '../model/backdrops';
import { MARKDOWN_SAMPLE, MARKDOWN_THEMES, MarkdownThemePack, markdownBaseOf, markdownColors, pickedMarkdownColors,
  resolveMarkdownTheme } from '../model/markdown-themes';
import { util } from '@kit.ArkTS';
import { LargeTitle } from '../common/Ui';
import { MarkdownView } from '../common/MarkdownView';
import { clearBackdrops, pickBackdrop } from '../platform/PhotoPicker';
import { TRANSLATE_LANGUAGES, languageName } from '../model/translation';

@Builder
export function SettingsBuilder(name: string, param: Object) {
  SettingsPage()
}

function appVersion(): string {
  try {
    return bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
  } catch {
    return '';
  }
}

// The look and translating replies, as on the desktop; the app lock; the computer this phone is on
// and what it may do there, and forgetting it.
@Component
struct SettingsPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MARKDOWN_KEY) look: MarkdownLook = currentMarkdown();
  @State version: number = 0;
  // A theme of the user's being made or edited, shown live until saved or dropped (null: none).
  @State draft: MarkdownThemePack | null = null;
  // 'markdown' / 'backdrop' / 'colors' while that group shows its defaults to compare, '' otherwise.
  @State comparing: string = '';
  @State libraryNote: string = '';
  @State lockable: boolean = false;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    this.lockable = lockAvailable();
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    if (this.comparing.length > 0 || this.draft !== null) {
      this.comparing = '';
      this.draft = null;
      this.showLook();
    }
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private forget(computer: Computer): void {
    this.getUIContext().showAlertDialog({
      title: $r('app.string.forget'),
      message: say('forget_confirm', computer.name),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.forget'),
        fontColor: this.colors.danger,
        action: () => {
          this.live().forget(computer.key);
          if (this.pathStack !== null) this.pathStack.clear();
        }
      }
    });
  }

  @Builder
  Row(title: ResourceStr, value: ResourceStr) {
    Row() {
      Text(title)
        .fontSize(16)
        .fontColor(this.colors.text)
        .layoutWeight(1)
      Text(value)
        .fontSize(14)
        .fontColor(this.colors.textMuted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
  }

  @Builder
  GroupTitle(title: ResourceStr) {
    Text(title)
      .fontSize(13)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.colors.textMuted)
      .padding({ left: Space.xs })
  }

  @Builder
  Security() {
    Row({ space: Space.md }) {
      Column({ space: 2 }) {
        Text($r('app.string.lock_on_open'))
          .fontSize(16)
          .fontColor(this.colors.text)
        if (!this.lockable) {
          Text($r('app.string.lock_unavailable'))
            .fontSize(13)
            .fontColor(this.colors.textMuted)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: this.live().lockOnOpen })
        .enabled(this.lockable)
        .selectedColor(this.colors.accent)
        .accessibilityText($r('app.string.lock_on_open'))
        .onChange((isOn: boolean) => this.live().setLockOnOpen(isOn))
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private pickPalette(palette: string): void {
    this.live().setPalette(palette);
    this.comparing = '';
    this.showLook();
  }

  private pickThemeMode(mode: string): void {
    this.live().setThemeMode(mode);
    this.comparing = '';
    this.showLook();
  }

  // A change to one background setting, kept and shown at once.
  private changeBackdrop(change: (settings: BackdropSettings) => void): void {
    const next: BackdropSettings = {
      mode: this.live().backdrop.mode, preset: this.live().backdrop.preset, opacity: this.live().backdrop.opacity,
      blur: this.live().backdrop.blur, surfaceOpacity: this.live().backdrop.surfaceOpacity, fit: this.live().backdrop.fit
    };
    change(next);
    this.live().setBackdrop(next);
    this.comparing = '';
    this.showLook();
  }

  private async choosePicture(): Promise<void> {
    const path = await pickBackdrop(this.context().filesDir);
    if (path === null) return;
    this.live().setBackdropImage(path);
    this.changeBackdrop((settings: BackdropSettings) => {
      settings.mode = 'image';
    });
  }

  private clearPicture(): void {
    clearBackdrops(this.context().filesDir, '');
    this.live().setBackdropImage('');
    this.changeBackdrop((settings: BackdropSettings) => {
      if (settings.mode === 'image') settings.mode = 'none';
    });
  }

  private pickMarkdownTheme(theme: string): void {
    this.live().setMarkdownTheme(theme);
    this.comparing = '';
    this.showLook();
  }

  // What the theme state shows: the saved look, the defaults of the group being compared, or the
  // draft theme over the saved library. Nothing saved changes until the user saves or resets.
  private showLook(): void {
    const session = this.live();
    if (this.comparing === 'markdown') {
      showMarkdownTheme('default', session.markdownPacks);
    } else if (this.draft !== null) {
      const others = session.markdownPacks.filter((each: MarkdownThemePack) => each.id !== this.draft!.id);
      showMarkdownTheme(`user:${this.draft.id}`, others.concat([this.draft]));
    } else {
      showMarkdownTheme(session.markdownTheme, session.markdownPacks);
    }
    if (this.comparing === 'backdrop') showBackdrop(backdropSettingsOf(null), '');
    else showBackdrop(session.backdrop, session.backdropImage);
    showPalette(this.comparing === 'colors' ? 'terracotta' : session.palette);
    showThemeMode(this.context(), this.comparing === 'colors' ? 'system' : session.themeMode);
  }

  private compare(group: string): void {
    this.comparing = this.comparing === group ? '' : group;
    this.showLook();
  }

  private resetGroup(group: string): void {
    this.comparing = '';
    this.live().resetGroup(group);
    this.showLook();
  }

  // 「基于当前主题新建」: a copy of the theme in use (its own colours too), under a new name.
  private newTheme(): void {
    const session = this.live();
    const pack = resolveMarkdownTheme(session.markdownTheme, session.markdownPacks);
    const id = util.generateRandomUUID(false);
    this.draft = pack !== null
      ? { id: id, name: say('markdown_theme_copy', pack.name), description: pack.description, author: pack.author, base: pack.base,
          primaryLight: pack.primaryLight, primaryDark: pack.primaryDark, secondaryLight: pack.secondaryLight, secondaryDark: pack.secondaryDark }
      : { id: id, name: say('markdown_theme_new_name'), description: '', author: '', base: markdownBaseOf(session.markdownTheme, session.markdownPacks),
          primaryLight: '', primaryDark: '', secondaryLight: '', secondaryDark: '' };
    this.libraryNote = '';
    this.comparing = '';
    this.showLook();
  }

  private editTheme(pack: MarkdownThemePack): void {
    this.draft = {
      id: pack.id, name: pack.name, description: pack.description, author: pack.author, base: pack.base,
      primaryLight: pack.primaryLight, primaryDark: pack.primaryDark, secondaryLight: pack.secondaryLight, secondaryDark: pack.secondaryDark
    };
    this.libraryNote = '';
    this.comparing = '';
    this.showLook();
  }

  // A change to the draft: a new object, so what shows it redraws.
  private changeDraft(change: (draft: MarkdownThemePack) => void): void {
    const now = this.draft;
    if (now === null) return;
    const next: MarkdownThemePack = {
      id: now.id, name: now.name, description: now.description, author: now.author, base: now.base,
      primaryLight: now.primaryLight, primaryDark: now.primaryDark, secondaryLight: now.secondaryLight, secondaryDark: now.secondaryDark
    };
    change(next);
    this.draft = next;
    this.showLook();
  }

  private draftValid(): boolean {
    const draft = this.draft;
    if (draft === null || draft.name.trim().length === 0) return false;
    const colour = /^(#[0-9A-Fa-f]{6})?$/;
    return colour.test(draft.primaryLight) && colour.test(draft.primaryDark) && colour.test(draft.secondaryLight) && colour.test(draft.secondaryDark)
      && (draft.primaryLight.length === 0) === (draft.primaryDark.length === 0)
      && (draft.secondaryLight.length === 0) === (draft.secondaryDark.length === 0);
  }

  private saveDraft(): void {
    const draft = this.draft;
    if (draft === null || !this.draftValid()) return;
    const trimmed: MarkdownThemePack = {
      id: draft.id, name: draft.name.trim(), description: draft.description.trim(), author: draft.author.trim(), base: draft.base,
      primaryLight: draft.primaryLight.toUpperCase(), primaryDark: draft.primaryDark.toUpperCase(),
      secondaryLight: draft.secondaryLight.toUpperCase(), secondaryDark: draft.secondaryDark.toUpperCase()
    };
    if (!this.live().saveMarkdownPack(trimmed)) {
      this.libraryNote = say('markdown_theme_library_full', 24);
      return;
    }
    this.draft = null;
    this.libraryNote = say('markdown_theme_saved');
    this.showLook();
  }

  private dropDraft(): void {
    this.draft = null;
    this.libraryNote = '';
    this.showLook();
  }

  private removeTheme(pack: MarkdownThemePack): void {
    this.getUIContext().showAlertDialog({
      title: $r('app.string.markdown_theme_remove'),
      message: say('markdown_theme_remove_confirm', pack.name),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.markdown_theme_remove'),
        fontColor: this.colors.danger,
        action: () => {
          if (this.draft !== null && this.draft.id === pack.id) this.draft = null;
          this.live().removeMarkdownPack(pack.id);
          this.showLook();
        }
      }
    });
  }

  // A gradient as a small card, as the palette swatches: its light side and its dark side.
  @Builder
  BackdropSwatch(preset: string) {
    Row() {
      Column()
        .layoutWeight(1)
        .height('100%')
        .linearGradient({ angle: backdropPainting(preset, false).angle, colors: this.paintingStops(backdropPainting(preset, false)) })
      Column()
        .layoutWeight(1)
        .height('100%')
        .linearGradient({ angle: backdropPainting(preset, true).angle, colors: this.paintingStops(backdropPainting(preset, true)) })
    }
    .width(56)
    .height(36)
    .borderRadius(Radius.sm)
    .clip(true)
    .border({ width: 1, color: this.colors.border })
  }

  // The swatch's wash: the painting's spots over its base, as stops along its angle.
  private paintingStops(painting: BackdropPainting): Array<[ResourceColor, number]> {
    const out: Array<[ResourceColor, number]> = [];
    out.push([painting.spots.length > 0 ? painting.spots[0].color : painting.base[0], 0]);
    out.push([painting.base[1], 0.5]);
    out.push([painting.spots.length > 1 ? painting.spots[1].color : painting.base[2], 1]);
    return out;
  }

  // The background's strength settings, by name: opacity, blur or surface.
  private sliderValue(kind: string): number {
    const backdrop = this.live().backdrop;
    return kind === 'blur' ? backdrop.blur : kind === 'surface' ? backdrop.surfaceOpacity : backdrop.opacity;
  }

  private sliderShown(kind: string): string {
    return kind === 'blur' ? `${this.sliderValue(kind)} vp` : `${this.sliderValue(kind)}%`;
  }

  private slide(kind: string, value: number): void {
    this.changeBackdrop((settings: BackdropSettings) => {
      if (kind === 'blur') settings.blur = value;
      else if (kind === 'surface') settings.surfaceOpacity = value;
      else settings.opacity = value;
    });
  }

  // A slider row; it reads its value itself, since a builder's arguments are taken once.
  @Builder
  SliderRow(kind: string, title: string, low: number, high: number) {
    Column({ space: 2 }) {
      Row() {
        Text(title)
          .fontSize(15)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Text(this.sliderShown(kind))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      Slider({ value: this.sliderValue(kind), min: low, max: high, step: 1 })
        .selectedColor(this.colors.accent)
        .trackColor(this.colors.raised)
        .blockColor(this.colors.accent)
        .width('100%')
        .accessibilityText(title)
        .onChange((next: number, mode: SliderChangeMode) => {
          if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.slide(kind, Math.round(next));
        })
    }
    .width('100%')
  }

  // A row of choices for a background setting, by name: mode or fit. It reads the current one
  // itself, since a builder's arguments are taken once.
  private choicePicked(kind: string): string {
    return kind === 'fit' ? this.live().backdrop.fit : this.live().backdrop.mode;
  }

  private choose(kind: string, value: string): void {
    if (kind === 'fit') {
      this.changeBackdrop((settings: BackdropSettings) => {
        settings.fit = value;
      });
      return;
    }
    if (value === 'image' && this.live().backdropImage.length === 0) {
      this.choosePicture();
      return;
    }
    this.changeBackdrop((settings: BackdropSettings) => {
      settings.mode = value;
    });
  }

  @Builder
  Choices(kind: string, values: string[]) {
    Row({ space: Space.sm }) {
      ForEach(values, (value: string) => {
        Text(say(`backdrop_${kind}_${value}`))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(value === this.choicePicked(kind) ? this.colors.accent : this.colors.text)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: Space.sm, bottom: Space.sm })
          .borderRadius(Radius.pill)
          .backgroundColor(value === this.choicePicked(kind) ? this.colors.accentSoft : this.colors.raised)
          .accessibilityDescription(value === this.choicePicked(kind) ? say('current') : '')
          .onClick(() => this.choose(kind, value))
      }, (value: string) => `${kind}:${value}:${value === this.choicePicked(kind)}`)
    }
    .width('100%')
  }

  @Builder
  Background() {
    Column({ space: Space.md }) {
      Text($r('app.string.backdrop_mode_hint'))
        .fontSize(13)
        .fontColor(this.colors.textMuted)
      this.Choices('mode', BACKDROP_MODES)
      if (this.live().backdrop.mode === 'preset') {
        Scroll() {
          Row({ space: Space.md }) {
            ForEach(BACKDROPS, (preset: string) => {
              Column({ space: Space.xs }) {
                this.BackdropSwatch(preset)
                Text(say(`backdrop_${preset.replace('-', '_')}`))
                  .fontSize(12)
                  .fontWeight(preset === this.live().backdrop.preset ? FontWeight.Bold : FontWeight.Normal)
                  .fontColor(preset === this.live().backdrop.preset ? this.colors.accent : this.colors.textMuted)
              }
              .padding(Space.xs)
              .borderRadius(Radius.md)
              .border({ width: 1.5, color: preset === this.live().backdrop.preset ? this.colors.accent : Color.Transparent })
              .accessibilityGroup(true)
              .accessibilityText(`${say(`backdrop_${preset.replace('-', '_')}`)}：${say(`backdrop_${preset.replace('-', '_')}_origin`)}`)
              .accessibilityDescription(preset === this.live().backdrop.preset ? say('current') : '')
              .onClick(() => this.changeBackdrop((settings: BackdropSettings) => {
                settings.preset = preset;
              }))
            }, (preset: string) => `${preset}:${preset === this.live().backdrop.preset}`)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%')
        Text(say(`backdrop_${this.live().backdrop.preset.replace('-', '_')}_origin`))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      if (this.live().backdrop.mode === 'image') {
        Row({ space: Space.sm }) {
          Text($r('app.string.backdrop_replace'))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
            .borderRadius(Radius.pill)
            .backgroundColor(this.colors.accentSoft)
            .onClick(() => this.choosePicture())
          Text($r('app.string.backdrop_clear'))
            .fontSize(14)
            .fontColor(this.colors.danger)
            .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
            .onClick(() => this.clearPicture())
        }
        Column({ space: Space.xs }) {
          Text($r('app.string.backdrop_fit'))
            .fontSize(15)
            .fontColor(this.colors.text)
          this.Choices('fit', BACKDROP_FITS)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
      if (this.live().backdrop.mode !== 'none') {
        this.SliderRow('opacity', say('backdrop_opacity'), 5, 100)
        this.SliderRow('blur', say('backdrop_blur'), 0, 30)
        this.SliderRow('surface', say('backdrop_surface'), 30, 95)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
  }

  // The theme's three colours in a small card, as the desktop's picker shows them.
  @Builder
  MarkdownSwatch(theme: string) {
    Column({ space: 3 }) {
      Row()
        .width(26)
        .height(9)
        .borderRadius(4.5)
        .backgroundColor(pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).accent.length > 0
          ? pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).accent : this.colors.accent)
      Row({ space: 3 }) {
        Circle()
          .width(9)
          .height(9)
          .fill(pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).secondary.length > 0
            ? pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).secondary : this.colors.text)
        Circle()
          .width(9)
          .height(9)
          .fill(this.colors.textMuted)
      }
    }
    .padding(Space.sm)
    .borderRadius(Radius.sm)
    .backgroundColor(this.colors.raised)
  }

  @Builder
  MarkdownThemes() {
    Column({ space: Space.md }) {
      Text($r('app.string.markdown_theme_hint'))
        .fontSize(13)
        .fontColor(this.colors.textMuted)
      Grid() {
        ForEach(MARKDOWN_THEMES, (theme: string) => {
          GridItem() {
            Row({ space: Space.sm }) {
              this.MarkdownSwatch(theme)
              Text(say(`markdown_theme_${theme}`))
                .fontSize(14)
                .fontWeight(theme === this.live().markdownTheme ? FontWeight.Bold : FontWeight.Normal)
                .fontColor(this.colors.text)
                .layoutWeight(1)
            }
            .width('100%')
            .padding(Space.sm)
            .borderRadius(Radius.md)
            .backgroundColor(theme === this.live().markdownTheme ? this.colors.accentSoft : Color.Transparent)
            .border({ width: 1.5, color: theme === this.live().markdownTheme ? this.colors.accent : this.colors.border })
            .accessibilityGroup(true)
            .accessibilityText(`${say(`markdown_theme_${theme}`)}：${say(`markdown_theme_${theme}_description`)}`)
            .accessibilityDescription(theme === this.live().markdownTheme ? say('current') : '')
            .onClick(() => this.pickMarkdownTheme(theme))
          }
        }, (theme: string) => `${theme}:${theme === this.live().markdownTheme}`)
      }
      .columnsTemplate('1fr 1fr')
      .columnsGap(Space.sm)
      .rowsGap(Space.sm)
      .width('100%')
      .height(3 * 60 + 2 * Space.sm)
      Text(this.themeDescription())
        .fontSize(13)
        .fontColor(this.colors.textMuted)
      // The desktop's sample, drawn as a reply is, so the theme is seen as it will be.
      Column() {
        MarkdownView({ text: MARKDOWN_SAMPLE })
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
      .accessibilityText($r('app.string.markdown_theme_preview'))
      this.MyThemes()
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
  }

  // What the theme in use is like: a built-in one's description, or the user's own note.
  private themeDescription(): string {
    const pack = resolveMarkdownTheme(this.live().markdownTheme, this.live().markdownPacks);
    if (pack === null) return say(`markdown_theme_${markdownBaseOf(this.live().markdownTheme, [])}_description`);
    return pack.description.length > 0 ? pack.description : say('markdown_theme_custom');
  }

  // A group's last row, as on the desktop: how many of its settings differ from the default, a
  // button to see the defaults without saving them, and one to go back to them.
  @Builder
  GroupFooter(group: string) {
    Column({ space: Space.sm }) {
      Divider()
        .color(this.colors.border)
      Row({ space: Space.md }) {
        Text(this.live().customizedCount(group) > 0 ? say('customized_count', this.live().customizedCount(group)) : say('customized_none'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
          .layoutWeight(1)
        if (this.live().customizedCount(group) > 0 || this.comparing === group) {
          Text(this.comparing === group ? $r('app.string.show_current') : $r('app.string.compare_defaults'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .onClick(() => this.compare(group))
          Text($r('app.string.reset_group'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .onClick(() => this.resetGroup(group))
        }
      }
      .width('100%')
      if (this.comparing === group) {
        Text($r('app.string.comparing_defaults'))
          .fontSize(12)
          .fontColor(this.colors.waiting)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, bottom: Space.md })
  }

  // A colour for the draft: the light or dark accent, from a few to tap or typed as #RRGGBB.
  @Builder
  ColourField(title: ResourceStr, which: string) {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        Text(title)
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Row()
          .width(22)
          .height(22)
          .borderRadius(11)
          .backgroundColor(/^#[0-9A-Fa-f]{6}$/.test(this.draftColour(which)) ? this.draftColour(which) : Color.Transparent)
          .border({ width: 1, color: this.colors.border })
        TextInput({ text: this.draftColour(which), placeholder: '#C2542D' })
          .width(120)
          .fontSize(14)
          .fontFamily('monospace')
          .maxLength(7)
          .backgroundColor(this.colors.raised)
          .onChange((value: string) => this.changeDraft((draft: MarkdownThemePack) => this.setDraftColour(draft, which, value.trim())))
      }
      .width('100%')
      Row({ space: Space.sm }) {
        ForEach(this.colourChoices(which), (colour: string) => {
          Circle()
            .width(24)
            .height(24)
            .fill(colour)
            .stroke(colour.toUpperCase() === this.draftColour(which).toUpperCase() ? this.colors.text : Color.Transparent)
            .strokeWidth(2)
            .accessibilityText(colour)
            .onClick(() => this.changeDraft((draft: MarkdownThemePack) => this.setDraftColour(draft, which, colour)))
        }, (colour: string) => `${which}:${colour}:${colour.toUpperCase() === this.draftColour(which).toUpperCase()}`)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  private draftColour(which: string): string {
    const draft = this.draft;
    if (draft === null) return '';
    return which === 'primaryDark' ? draft.primaryDark : which === 'secondaryLight' ? draft.secondaryLight
      : which === 'secondaryDark' ? draft.secondaryDark : draft.primaryLight;
  }

  private setDraftColour(draft: MarkdownThemePack, which: string, value: string): void {
    if (which === 'primaryDark') draft.primaryDark = value;
    else if (which === 'secondaryLight') draft.secondaryLight = value;
    else if (which === 'secondaryDark') draft.secondaryDark = value;
    else draft.primaryLight = value;
  }

  // The built-in themes' own colours for that slot, to start from.
  private colourChoices(which: string): string[] {
    const dark = which.endsWith('Dark');
    const secondary = which.startsWith('secondary');
    const out: string[] = [];
    for (const theme of MARKDOWN_THEMES) {
      const colours = markdownColors(theme, dark);
      const value = secondary ? colours.secondary : colours.accent;
      if (value.length > 0) {
        const hex = `#${value.slice(3)}`;
        if (out.indexOf(hex) < 0) out.push(hex);
      }
    }
    return out;
  }

  // Whether the draft sets its own colour of a kind ('primary' or 'secondary').
  private ownColour(kind: string): boolean {
    const draft = this.draft;
    if (draft === null) return false;
    return kind === 'secondary' ? draft.secondaryLight.length > 0 || draft.secondaryDark.length > 0 : draft.primaryLight.length > 0 || draft.primaryDark.length > 0;
  }

  private toggleOwnColour(kind: string, on: boolean): void {
    this.changeDraft((draft: MarkdownThemePack) => {
      const colours = pickedMarkdownColors(`user:${draft.id}`, [draft], false);
      const darkColours = pickedMarkdownColors(`user:${draft.id}`, [draft], true);
      const hex = (value: string, fallback: string): string => value.length > 0 ? `#${value.slice(3)}` : fallback;
      if (kind === 'secondary') {
        draft.secondaryLight = on ? hex(colours.secondary, '#923951') : '';
        draft.secondaryDark = on ? hex(darkColours.secondary, '#FFD174') : '';
      } else {
        draft.primaryLight = on ? hex(colours.accent, '#C2542D') : '';
        draft.primaryDark = on ? hex(darkColours.accent, '#E0754C') : '';
      }
    });
  }

  @Builder
  TextField(title: ResourceStr, value: string, limit: number, change: (value: string) => void) {
    Column({ space: Space.xs }) {
      Text(title)
        .fontSize(14)
        .fontColor(this.colors.text)
      TextInput({ text: value })
        .fontSize(14)
        .maxLength(limit)
        .backgroundColor(this.colors.raised)
        .onChange((next: string) => change(next))
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  // The draft being edited: its name, author and note, the theme it starts from, and its own
  // colours; the sample above shows it live.
  @Builder
  ThemeEditor() {
    Column({ space: Space.md }) {
      Text($r('app.string.markdown_theme_draft_hint'))
        .fontSize(13)
        .fontColor(this.colors.waiting)
      this.TextField($r('app.string.markdown_theme_name'), this.draft !== null ? this.draft.name : '', 80,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.name = value;
        }))
      this.TextField($r('app.string.markdown_theme_author'), this.draft !== null ? this.draft.author : '', 80,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.author = value;
        }))
      this.TextField($r('app.string.markdown_theme_summary'), this.draft !== null ? this.draft.description : '', 240,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.description = value;
        }))
      Column({ space: Space.xs }) {
        Text($r('app.string.markdown_theme_base'))
          .fontSize(14)
          .fontColor(this.colors.text)
        Scroll() {
          Row({ space: Space.sm }) {
            ForEach(MARKDOWN_THEMES, (theme: string) => {
              Text(say(`markdown_theme_${theme}`))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.draft !== null && this.draft.base === theme ? this.colors.accent : this.colors.text)
                .padding({ left: Space.md, right: Space.md, top: Space.xs, bottom: Space.xs })
                .borderRadius(Radius.pill)
                .backgroundColor(this.draft !== null && this.draft.base === theme ? this.colors.accentSoft : this.colors.raised)
                .onClick(() => this.changeDraft((draft: MarkdownThemePack) => {
                  draft.base = theme;
                }))
            }, (theme: string) => `${theme}:${this.draft !== null && this.draft.base === theme}`)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      Row({ space: Space.md }) {
        Text($r('app.string.markdown_theme_primary'))
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.ownColour('primary') })
          .selectedColor(this.colors.accent)
          .accessibilityText($r('app.string.markdown_theme_primary'))
          .onChange((isOn: boolean) => this.toggleOwnColour('primary', isOn))
      }
      .width('100%')
      if (this.ownColour('primary')) {
        this.ColourField($r('app.string.theme_light'), 'primaryLight')
        this.ColourField($r('app.string.theme_dark'), 'primaryDark')
      }
      Row({ space: Space.md }) {
        Text($r('app.string.markdown_theme_secondary'))
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.ownColour('secondary') })
          .selectedColor(this.colors.accent)
          .accessibilityText($r('app.string.markdown_theme_secondary'))
          .onChange((isOn: boolean) => this.toggleOwnColour('secondary', isOn))
      }
      .width('100%')
      if (this.ownColour('secondary')) {
        this.ColourField($r('app.string.theme_light'), 'secondaryLight')
        this.ColourField($r('app.string.theme_dark'), 'secondaryDark')
      }
      if (!this.draftValid()) {
        Text($r('app.string.markdown_theme_invalid'))
          .fontSize(13)
          .fontColor(this.colors.danger)
      }
      Row({ space: Space.sm }) {
        Button($r('app.string.markdown_theme_save'))
          .enabled(this.draftValid())
          .backgroundColor(this.colors.accent)
          .fontColor(this.colors.accentText)
          .onClick(() => this.saveDraft())
        Button($r('app.string.markdown_theme_cancel'))
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.dropDraft())
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.md)
    .border({ width: 1, color: this.colors.accent })
  }

  // 「我的主题」: the user's own themes, to pick, edit or remove, and the button to make one.
  @Builder
  MyThemes() {
    Column({ space: Space.sm }) {
      Text($r('app.string.markdown_theme_library'))
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.text)
      ForEach(this.live().markdownPacks, (pack: MarkdownThemePack) => {
        Row({ space: Space.sm }) {
          this.MarkdownSwatch(`user:${pack.id}`)
          Column({ space: 2 }) {
            Text(pack.name)
              .fontSize(14)
              .fontWeight(`user:${pack.id}` === this.live().markdownTheme ? FontWeight.Bold : FontWeight.Normal)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(pack.author.length > 0 ? pack.author : say(`markdown_theme_${pack.base}`))
              .fontSize(12)
              .fontColor(this.colors.textMuted)
              .maxLines(1)
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          .onClick(() => this.pickMarkdownTheme(`user:${pack.id}`))
          Text($r('app.string.edit'))
            .fontSize(13)
            .fontColor(this.colors.accent)
            .enabled(this.draft === null)
            .onClick(() => this.editTheme(pack))
          Text($r('app.string.markdown_theme_remove'))
            .fontSize(13)
            .fontColor(this.colors.danger)
            .enabled(this.draft === null)
            .onClick(() => this.removeTheme(pack))
        }
        .width('100%')
        .padding(Space.sm)
        .borderRadius(Radius.md)
        .backgroundColor(`user:${pack.id}` === this.live().markdownTheme ? this.colors.accentSoft : Color.Transparent)
        .border({ width: 1.5, color: `user:${pack.id}` === this.live().markdownTheme ? this.colors.accent : this.colors.border })
        .accessibilityDescription(`user:${pack.id}` === this.live().markdownTheme ? say('current') : '')
      }, (pack: MarkdownThemePack) => `${pack.id}:${pack.name}:${pack.base}:${pack.primaryLight}:${pack.secondaryLight}:${`user:${pack.id}` === this.live().markdownTheme}`)
      if (this.live().markdownPacks.length === 0) {
        Text($r('app.string.markdown_theme_library_empty'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      if (this.draft === null) {
        Button($r('app.string.markdown_theme_create'))
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.newTheme())
      } else {
        this.ThemeEditor()
      }
      if (this.libraryNote.length > 0) {
        Text(this.libraryNote)
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  private themeModeName(mode: string): string {
    return say(`theme_${mode}`);
  }

  // A palette as a small card split down the middle, its light side and its dark side, each the
  // canvas with the accent on it.
  @Builder
  Swatch(palette: string) {
    Row() {
      Column() {
        Circle()
          .width(10)
          .height(10)
          .fill(paletteColors(palette, false).accent)
      }
      .layoutWeight(1)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(paletteColors(palette, false).bg)
      Column() {
        Circle()
          .width(10)
          .height(10)
          .fill(paletteColors(palette, true).accent)
      }
      .layoutWeight(1)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(paletteColors(palette, true).bg)
    }
    .width(56)
    .height(36)
    .borderRadius(Radius.sm)
    .clip(true)
    .border({ width: 1, color: this.colors.border })
  }

  @Builder
  Appearance() {
    Column({ space: Space.sm }) {
      Text($r('app.string.theme'))
        .fontSize(16)
        .fontColor(this.colors.text)
      Row({ space: Space.sm }) {
        ForEach(THEME_MODES, (mode: string) => {
          Text(this.themeModeName(mode))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(mode === this.live().themeMode ? this.colors.accent : this.colors.text)
            .textAlign(TextAlign.Center)
            .layoutWeight(1)
            .padding({ top: Space.sm, bottom: Space.sm })
            .borderRadius(Radius.pill)
            .backgroundColor(mode === this.live().themeMode ? this.colors.accentSoft : this.colors.raised)
            .accessibilityDescription(mode === this.live().themeMode ? say('current') : '')
            .onClick(() => this.pickThemeMode(mode))
        }, (mode: string) => `${mode}:${mode === this.live().themeMode}`)
      }
      .width('100%')
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    Column({ space: Space.sm }) {
      Text($r('app.string.palette'))
        .fontSize(16)
        .fontColor(this.colors.text)
      Scroll() {
        Row({ space: Space.md }) {
          ForEach(PALETTES, (palette: string) => {
            Column({ space: Space.xs }) {
              this.Swatch(palette)
              Text(say(`palette_${palette}`))
                .fontSize(12)
                .fontWeight(palette === this.live().palette ? FontWeight.Bold : FontWeight.Normal)
                .fontColor(palette === this.live().palette ? this.colors.accent : this.colors.textMuted)
            }
            .padding(Space.xs)
            .borderRadius(Radius.md)
            .border({ width: 1.5, color: palette === this.live().palette ? this.colors.accent : Color.Transparent })
            .accessibilityGroup(true)
            .accessibilityText(`${say(`palette_${palette}`)}：${say(`palette_${palette}_origin`)}`)
            .accessibilityDescription(palette === this.live().palette ? say('current') : '')
            .onClick(() => this.pickPalette(palette))
          }, (palette: string) => `${palette}:${palette === this.live().palette}`)
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .align(Alignment.Start)
      .width('100%')
      Text(say(`palette_${this.live().palette}_origin`))
        .fontSize(13)
        .fontColor(this.colors.textMuted)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
  }

  @Builder
  Translation() {
    Column({ space: Space.sm }) {
      Text($r('app.string.translate_to'))
        .fontSize(16)
        .fontColor(this.colors.text)
      Scroll() {
        Row({ space: Space.sm }) {
          ForEach(TRANSLATE_LANGUAGES, (language: string) => {
            Text(languageName(language))
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(language === this.live().translateTo ? this.colors.accent : this.colors.text)
              .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
              .borderRadius(Radius.pill)
              .backgroundColor(language === this.live().translateTo ? this.colors.accentSoft : this.colors.raised)
              .accessibilityDescription(language === this.live().translateTo ? say('current') : '')
              .onClick(() => this.live().setTranslateTo(language))
          }, (language: string) => `${language}:${language === this.live().translateTo}`)
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .align(Alignment.Start)
      .width('100%')
      Text($r('app.string.translate_to_hint'))
        .fontSize(13)
        .fontColor(this.colors.textMuted)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    Row({ space: Space.md }) {
      Column({ space: 2 }) {
        Text($r('app.string.auto_translate'))
          .fontSize(16)
          .fontColor(this.colors.text)
        Text($r('app.string.auto_translate_hint'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: this.live().autoTranslate })
        .selectedColor(this.colors.accent)
        .accessibilityText($r('app.string.auto_translate'))
        .onChange((isOn: boolean) => this.live().setAutoTranslate(isOn))
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    if (this.live().computer() !== null && !this.live().translateSupported()) {
      Text(this.live().canOperate() ? $r('app.string.translate_unsupported') : $r('app.string.translate_view_only'))
        .fontSize(13)
        .fontColor(this.colors.waiting)
        .width('100%')
        .padding({ left: Space.lg, right: Space.lg, bottom: Space.md })
    }
  }

  @Builder
  ThisComputer() {
    Row() {
      Text(this.live().computer() !== null ? this.live().computer()!.name : '')
        .fontSize(16)
        .fontColor(this.colors.text)
        .layoutWeight(1)
      Text(this.live().computer() !== null ? this.live().computer()!.hosts.join(' · ') : '')
        .fontSize(14)
        .fontColor(this.colors.textMuted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    Row() {
      Text($r('app.string.access'))
        .fontSize(16)
        .fontColor(this.colors.text)
        .layoutWeight(1)
      Text(this.live().access() === 'operate' ? $r('app.string.access_operate') : $r('app.string.access_view'))
        .fontSize(14)
        .fontColor(this.colors.textMuted)
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    Text($r('app.string.forget'))
      .fontSize(16)
      .fontColor(this.colors.danger)
      .width('100%')
      .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
      .onClick(() => {
        const computer = this.live().computer();
        if (computer !== null) this.forget(computer);
      })
  }

  @Builder
  About() {
    this.Row($r('app.string.app_name'), appVersion())
  }

  build() {
    NavDestination() {
      Scroll() {
        Column({ space: Space.xl }) {
          LargeTitle({ title: say('settings') })
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.appearance'))
            Column() {
              this.Appearance()
              this.GroupFooter('colors')
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.backdrop'))
            Column() {
              this.Background()
              this.GroupFooter('backdrop')
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.markdown_theme'))
            Column() {
              this.MarkdownThemes()
              this.GroupFooter('markdown')
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.translation'))
            Column() {
              this.Translation()
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.security'))
            Column() {
              this.Security()
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          if (this.live().computer() !== null) {
            Column({ space: Space.sm }) {
              this.GroupTitle($r('app.string.this_computer'))
              Column() {
                this.ThisComputer()
              }
              .width('100%')
              .borderRadius(Radius.lg)
              .backgroundColor(this.colors.surface)
              .border({ width: 0.5, color: this.colors.border })
              .clip(true)
            }
            .alignItems(HorizontalAlign.Start)
          }
          Column({ space: Space.sm }) {
            this.GroupTitle($r('app.string.about'))
            Column() {
              this.About()
            }
            .width('100%')
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            .clip(true)
          }
          .alignItems(HorizontalAlign.Start)
          Text($r('app.string.settings_footer'))
            .fontSize(13)
            .lineHeight(19)
            .fontColor(this.colors.textMuted)
            .textAlign(TextAlign.Center)
            .width('100%')
        }
        .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.xxl })
      }
      .align(Alignment.Top)
      .height('100%')
    }
    .title('')
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
