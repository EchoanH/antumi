import { common } from '@kit.AbilityKit';
import { CallTargets, ChatView, Delivery, Session } from '../session/session';
import { AgentCommand, ChatDiff, ChatImage, ChatItem, ChatModel, QuestionEntry, QuestionOption, Queued, ShownOptions, StageState, Todo, ToolCall, chatItemKey, latestState, openRequest,
  shownOptions } from '../model/chat';
import { ChatRow, chatRows } from '../model/chat-rows';
import { RowSource } from '../common/RowSource';
import { uniqueKeys } from '../model/row-changes';
import { CONTEXT_COMPACTED, decisionText, diffCounts, exitCode, isPlanApproval, modeName, readableNotice, resolutionText, runSummary,
  toolLabel, toolStatus, turnText, usageLimitText } from '../model/chat-text';
import { BackgroundWork, LIMIT_SOON_MS, backgroundCount, backgroundLabel, backgroundWork, bareCommand, canStop, isBackgroundCommand, limitAt,
  limitText, ranFor } from '../model/background';
import { TodoEntry, TodoGroup, TodoView, checklistDone, checklistOpen, currentStep, doneTodoCount, openTodoCount, todoGroupDone, todoView } from '../model/todos';
import { Conversation, agentName, conversationWorking, handOffable, isCommandRequest, relativePath, where } from '../model/conversation';
import { sessionFor } from '../common/SessionPage';
import { MarkdownView } from '../common/MarkdownView';
import { ChatImageView } from '../common/ChatImageView';
import { pickPhotos, PickedPhoto } from '../platform/PhotoPicker';
import { confirmTap, tap } from '../platform/Haptics';
import { LOCKED_KEY } from '../platform/AppLock';
import { ModelProvider, agentTakesProviders, effortName, providerServes } from '../model/usage';
import { say } from '../model/words';
import { BACKDROP_KEY, Backdrop, PALETTE_KEY, Radius, Space, currentBackdrop, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { TranslationState, needsTranslation } from '../model/translation';
import { AgentAvatar, TypeSize } from '../common/Ui';
import { MOTION_KEY, arrival, dockIn } from '../common/Motion';
import { barGlass } from '../common/Glass';
import { withAlpha } from '../model/backdrops';
import { Placed, Suggestion, SavedCommand, Trigger, agentPicks, expandPrompt, expandSaved, filePicks, placePick, rankPicks, savedCommands, squadPicks, triggerAt } from '../model/mentions';

interface ProviderOption {
  id: string | null;
  name: string;
}

interface AnswerOption {
  key: string;
  label: string;
  decision: string;
  choice: string | null;
}

// A chat's title bar, title and subtitle: the list starts below it while the bar overlays it.
const TITLE_BAR_HEIGHT = 64;

@Builder
export function ChatBuilder(name: string, param: Object) {
  ChatPage({ conversationId: typeof param === 'string' ? param : '' })
}

// One conversation: its messages and the agent's work as they stream in, the request it waits on
// docked above the input, and the input itself while this phone may operate.
@Component
struct ChatPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(MOTION_KEY) motion: boolean = true;
  @StorageProp(BACKDROP_KEY) backdrop: Backdrop = currentBackdrop();
  @State version: number = 0;
  @State draft: string = '';
  // Pictures already uploaded for the message being written, and how many are still going up.
  @State draftImages: ChatImage[] = [];
  // How tall the dock over the bottom of the list is: with the system's glass the messages scroll
  // under it, and the list leaves this much room after its last one.
  @State dockHeight: number = 0;
  // False while the page slides in: the list holds no rows then, because building the ones on screen
  // (Markdown and all) blocks the main thread for about a second, and the slide cannot move while it
  // does. The rows come once the slide is over.
  @State ready: boolean = false;
  private readyTimer: number = -1;
  // The rows the list builds lazily, only those on screen and a few around them.
  private source: RowSource = new RowSource();
  // Where the caret is, for the @ and / menu; what it offers now, and for which @word or /word.
  @State caret: number = 0;
  @State suggestions: Suggestion[] = [];
  @State suggestionsFor: string = '';
  private inputController: TextAreaController = new TextAreaController();
  // Looked up once a conversation: what it may call, and the user's own commands.
  private targets: CallTargets | null = null;
  private saved: SavedCommand[] | null = null;
  private lookFor: number = 0;
  private lookTimer: number = -1;
  @State uploading: number = 0;
  @State busy: string = '';
  @State open: string = '';
  @State planMode: string = '';
  @State picked: Map<string, string[]> = new Map<string, string[]>();
  @State pickedFor: string = '';
  @State planModeFor: string = '';
  @State optionsOpen: boolean = false;
  // The sheets the dock opens: the agent's checklist, the conversation's to-dos, the background list.
  @State checklistShown: boolean = false;
  @State todosShown: boolean = false;
  @State backgroundShown: boolean = false;
  // Which side of the to-do sheet shows: 'open' (what is left) or 'done' (what is ticked).
  @State todoSide: string = 'open';
  // Ticks while background work runs, for how long each has run and its time limit.
  @State now: number = Date.now();
  private clock: number = -1;
  // Which list the options sheet shows: '' for the overview, else mode, model, effort or provider.
  @State picking: string = '';
  conversationId: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private scroller: Scroller = new Scroller();
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    this.version = session.version;
    // Watched even while offline: the session reads every watched chat again once it connects.
    session.watch(this.conversationId);
    this.readyTimer = setTimeout(() => this.openRows(), 900);
    this.clock = setInterval(() => {
      if (this.backgroundOut().length > 0) this.now = Date.now();
    }, 1000);
  }


  // The session, read through the change counter so that whatever shows it redraws on a change:
  // ArkUI redraws only what read a state that changed.
  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // A finished reply in another language than the one the user reads, on a computer that
  // translates for this phone.
  private foreign(item: ChatItem): boolean {
    return !item.streaming && item.text.length > 0 && this.live().translateSupported() && needsTranslation(item.text, this.live().translateTo);
  }

  private translated(item: ChatItem): TranslationState | null {
    return this.live().translation(this.conversationId, chatItemKey(item));
  }

  // The reply as shown: its translation, unless the user turned back to the original.
  private shownText(item: ChatItem): string {
    const result = this.translated(item);
    if (result === null || result.state !== 'done' || this.live().showingOriginal(this.conversationId, chatItemKey(item))) return item.text;
    return result.text;
  }

  // Every row as the list shows it now: what the page holds of it (opened, being answered,
  // translated) folded into its version, so a change there redraws it.
  private shownRows(): ChatRow[] {
    const rows: ChatRow[] = this.rows();
    const keys: string[] = uniqueKeys(rows.map((row: ChatRow): string => row.key));
    return rows.map((row: ChatRow, index: number): ChatRow => {
      const opened = this.open === row.key || this.open.startsWith(`${row.key}/`) || (row.item !== null && this.open === row.item.id);
      const shown: ChatRow = { key: keys[index], kind: row.kind, item: row.item, tools: row.tools, version: `${row.version}:${opened ? 'open' : ''}:${this.busy}:${this.translationMark(row)}` };
      return shown;
    });
  }

  // What the rows were last read for. The page draws again for many reasons (a letter typed, the
  // dock's height, the glass settling), none of which changes a row: only the chat's change counter,
  // the opened row and busy do (a translation or its language changes the counter too).
  private rowsFor: string = '';

  // Read as the page draws: the source follows, once per change of what the rows are made of
  // instead of once per draw (up to 200 rows read, each with its translation).
  private refreshRows(): number {
    if (!this.ready) return 0;
    const reading = `${this.conversationId}|${this.version}|${this.open}|${this.busy}`;
    if (reading !== this.rowsFor) {
      this.rowsFor = reading;
      this.source.set(this.shownRows());
    }
    return this.source.totalCount();
  }

  // A row's translation as it stands, for its key: the row is drawn again when it changes, or when
  // the language or the computer's support for translating does.
  private translationMark(row: ChatRow): string {
    const item = row.item;
    if (row.kind !== 'item' || item === null || item.kind !== 'assistant') return '';
    const result = this.translated(item);
    const original = this.live().showingOriginal(this.conversationId, chatItemKey(item));
    return `${this.live().translateTo}:${this.live().translateSupported()}:${result === null ? '' : result.state}:${original}`;
  }

  // With auto-translate on, a foreign reply is translated once it comes on screen.
  private autoTranslate(item: ChatItem): void {
    if (!this.live().autoTranslate || !this.foreign(item) || this.translated(item) !== null) return;
    this.live().translate(this.conversationId, chatItemKey(item), item.text);
  }

  @Builder
  TranslateBar(item: ChatItem) {
    Row({ space: Space.xs }) {
      if (this.translated(item) !== null && this.translated(item)!.state === 'pending') {
        LoadingProgress()
          .width(14)
          .height(14)
          .color(this.colors.text3)
        Text($r('app.string.translating'))
          .fontSize(12)
          .fontColor(this.colors.text3)
      } else if (this.translated(item) !== null && this.translated(item)!.state === 'done') {
        Text(this.live().showingOriginal(this.conversationId, chatItemKey(item)) ? $r('app.string.show_translation') : $r('app.string.show_original'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .onClick(() => this.live().toggleOriginal(this.conversationId, chatItemKey(item)))
        Text(this.translated(item)!.model.length > 0 ? say('translated_by', this.translated(item)!.model) : say('translated_by_default'))
          .fontSize(12)
          .fontColor(this.colors.text3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else {
        Text(this.translated(item) !== null && this.translated(item)!.state === 'failed' ? $r('app.string.retry_translation') : $r('app.string.translate'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .onClick(() => {
            tap();
            this.live().translate(this.conversationId, chatItemKey(item), item.text, true);
          })
        if (this.translated(item) !== null && this.translated(item)!.state === 'failed') {
          Text(this.translated(item)!.error)
            .fontSize(12)
            .fontColor(this.colors.danger)
            .maxLines(2)
            .layoutWeight(1)
        }
      }
    }
    .width('100%')
  }

  // The slide is over: the list gets its rows.
  private openRows(): void {
    if (this.ready) return;
    if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
    this.readyTimer = -1;
    this.ready = true;
  }

  aboutToDisappear(): void {
    if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
    if (this.clock >= 0) clearInterval(this.clock);
    if (this.unsubscribe !== null) this.unsubscribe();
    this.live().unwatch(this.conversationId);
  }

  private conversation(): Conversation | null {
    return this.live().conversations.get(this.conversationId) ?? null;
  }

  private items(): ChatItem[] {
    return this.live().chatItems(this.conversationId);
  }

  private chat(): ChatView | null {
    return this.live().chats.get(this.conversationId) ?? null;
  }

  private request(): ChatItem | null {
    return openRequest(this.items());
  }

  private stage(): StageState | null {
    return latestState(this.items());
  }

  // The mode, model and effort the options show: the running agent's, or with none running, what
  // the next start takes. null without a stage to offer them.
  private shown(): ShownOptions | null {
    const stage = this.stage();
    const conversation = this.conversation();
    if (stage === null || conversation === null) return null;
    return shownOptions(stage, {
      running: conversation.sessionId !== null, permissionMode: conversation.permissionMode, model: conversation.nextModel, effort: conversation.nextEffort
    });
  }

  private operate(): boolean {
    const conversation = this.conversation();
    return this.live().canOperate() && conversation !== null && conversation.parentId === null;
  }

  private working(): boolean {
    const conversation = this.conversation();
    return conversation !== null && conversationWorking(conversation) && this.request() === null;
  }

  private rows(): ChatRow[] {
    return chatRows(this.items(), this.working(), this.request());
  }

  // Running subagents and background commands, for the working line and its list.
  private backgroundOut(): BackgroundWork[] {
    return backgroundWork(this.items());
  }

  // Only background work left running: the turn is over, and a message starts the next one.
  private onlyBackground(): boolean {
    const conversation = this.conversation();
    return conversation !== null && conversation.betweenTurns;
  }

  // The agent's checklist while steps remain, from the stage's state as the desktop's dock reads it.
  private checklist(): Todo[] {
    const stage = this.stage();
    return stage !== null && this.working() && checklistOpen(stage.todos) ? stage.todos : [];
  }

  private todoGroups(): TodoGroup[] {
    return this.live().todosOf(this.conversationId);
  }

  private stopWork(work: BackgroundWork): void {
    confirmTap();
    this.live().stopBackground(this.conversationId, work.item.id);
  }

  private stoppable(work: BackgroundWork): boolean {
    return this.live().backgroundStoppable() && canStop(work.tool);
  }

  // A turn under way, as opposed to only background work: then the input queues and offers a stop.
  private turnRunning(): boolean {
    return this.working() && !this.onlyBackground();
  }

  private async checkTodo(groupId: string, itemId: string | null, done: boolean): Promise<void> {
    tap();
    await this.live().checkTodo(this.conversationId, groupId, itemId, done);
  }

  private roots(): string[] {
    const conversation = this.conversation();
    return conversation === null ? [] : conversation.projectPaths;
  }

  private hasDraft(): boolean {
    return (this.draft.trim().length > 0 || this.draftImages.length > 0) && this.uploading === 0;
  }

  // Whether a message can go into the turn running now, as the desktop's 「立刻插入」: the agent
  // takes one (the stage's steerable) and is at work, not only on background work.
  private canInsert(): boolean {
    const stage = this.stage();
    return stage !== null && stage.steerable && this.turnRunning();
  }

  private send(steer: boolean = false): void {
    if (!this.hasDraft()) return;
    confirmTap();
    // The user's own command goes as its prompt; the agent's own goes as typed.
    const expanded = this.saved !== null ? expandSaved(this.draft, this.saved) : null;
    this.live().submit(this.conversationId, expanded ?? this.draft, this.draftImages, steer && this.canInsert());
    this.suggestions = [];
    this.suggestionsFor = '';
    this.draft = '';
    this.draftImages = [];
    this.scroller.scrollEdge(Edge.Bottom);
  }

  // What the @word or /word at the caret offers, looked up as it is typed: the agent's commands
  // and skills and the user's own for /, the conversation's files and whom it may call for @. A
  // pick replaces the word with what the agent reads.
  private trigger(): Trigger | null {
    if (!this.live().mentionsSupported()) return null;
    return triggerAt(this.draft, Math.min(this.caret, this.draft.length));
  }

  private lookUp(): void {
    const trigger = this.trigger();
    const key = trigger === null ? '' : `${trigger.kind}:${trigger.start}:${trigger.query}`;
    if (key === this.suggestionsFor) return;
    this.suggestionsFor = key;
    if (this.lookTimer >= 0) clearTimeout(this.lookTimer);
    if (trigger === null) {
      this.suggestions = [];
      return;
    }
    const asked = ++this.lookFor;
    // Long enough that a word typed at speed asks once.
    this.lookTimer = setTimeout(() => {
      this.lookTimer = -1;
      this.findPicks(trigger).then((found: Suggestion[]) => {
        if (asked === this.lookFor) this.suggestions = found.slice(0, 30);
      });
    }, trigger.kind === 'mention' ? 120 : 0);
  }

  private async findPicks(trigger: Trigger): Promise<Suggestion[]> {
    const conversation = this.conversation();
    if (conversation === null) return [];
    const session = this.live();
    if (trigger.kind === 'command') {
      if (this.saved === null) this.saved = savedCommands(await session.savedCommands(), conversation.projectPaths);
      const mine: Suggestion[] = this.saved.map((command: SavedCommand): Suggestion => {
        const takes = command.prompt.indexOf('$ARGUMENTS') >= 0;
        const first = command.prompt.split('\n')[0];
        const suggestion: Suggestion = {
          kind: 'saved', name: command.name, detail: command.description.length > 0 ? command.description : first,
          text: takes ? `/${command.name}` : expandPrompt(command.prompt, ''), takesArguments: takes
        };
        return suggestion;
      });
      const stage = this.stage();
      const offered: AgentCommand[] = stage !== null ? stage.commands : [];
      const agents: Suggestion[] = offered.map((command: AgentCommand): Suggestion => {
        const suggestion: Suggestion = {
          kind: command.skill ? 'skill' : 'command', name: command.name, detail: command.description, text: `/${command.name}`,
          takesArguments: command.skill || command.argumentHint !== null
        };
        return suggestion;
      });
      const skills = agents.filter((pick: Suggestion) => pick.kind === 'skill');
      const own = agents.filter((pick: Suggestion) => pick.kind !== 'skill');
      return rankPicks(mine.concat(own, skills), trigger.query);
    }
    if (this.targets === null) this.targets = await session.callTargets(this.conversationId);
    const called = rankPicks(agentPicks(this.targets.agents).concat(squadPicks(this.targets.squads)), trigger.query);
    const files = filePicks(await session.searchFiles(this.conversationId, trigger.query), conversation.agent, conversation.projectPaths.length > 0 ? conversation.projectPaths[0] : '');
    return called.concat(files);
  }

  private choose(pick: Suggestion): void {
    const trigger = this.trigger();
    if (trigger === null) return;
    tap();
    // The user's own command with arguments, or an agent's that takes some, waits for them; one
    // with none expands, or goes as typed when sent.
    const command = pick.takesArguments || pick.kind !== 'saved' ? `${pick.text} ` : pick.text;
    const placed: Placed = trigger.kind === 'command' ? { text: command, caret: command.length } : placePick(this.draft, trigger, pick.text);
    this.draft = placed.text;
    this.caret = placed.caret;
    this.suggestions = [];
    this.suggestionsFor = `picked:${placed.caret}`;
    setTimeout(() => this.inputController.caretPosition(placed.caret), 0);
  }

  // Up to ten pictures a message, as core takes; each goes up as soon as it is picked.
  private async addPhotos(): Promise<void> {
    tap();
    const room = 10 - this.draftImages.length;
    if (room <= 0) return;
    const photos = await pickPhotos(room);
    for (const photo of photos) {
      this.uploading += 1;
      this.upload(photo);
    }
  }

  private async upload(photo: PickedPhoto): Promise<void> {
    const uploaded = await this.live().uploadImage(photo.bytes, photo.width, photo.height);
    this.uploading -= 1;
    if (uploaded !== null) this.draftImages = this.draftImages.concat([uploaded]);
  }

  private removeImage(id: string): void {
    this.draftImages = this.draftImages.filter((each: ChatImage) => each.id !== id);
  }

  private async answer(item: ChatItem, option: AnswerOption): Promise<void> {
    confirmTap();
    const session = this.live();
    const approval = item.approval;
    if (session === null || approval === null) return;
    this.busy = option.key;
    const plan = isPlanApproval(item) && option.decision !== 'deny' ? this.shownPlanMode() : null;
    await session.respond(this.conversationId, approval.requestId, option.decision, option.choice, plan, null);
    this.busy = '';
  }

  private async submitAnswers(item: ChatItem): Promise<void> {
    const session = this.live();
    const question = item.question;
    if (session === null || question === null) return;
    const answers = new Map<string, string[]>(this.picks());
    for (const entry of question.questions) {
      const field = entry.freeTextField;
      if (field === null) continue;
      const text = this.typed(entry).trim();
      if (text.length > 0) answers.set(field, [text]);
      else answers.delete(field);
    }
    this.busy = 'answers';
    const accepted = await session.respond(this.conversationId, question.requestId, 'allow', null, null, answers);
    if (accepted && this.pickedFor === question.requestId) this.picked = new Map<string, string[]>();
    this.busy = '';
  }

  private answers(item: ChatItem): AnswerOption[] {
    const approval = item.approval;
    if (approval === null) return [];
    const out: AnswerOption[] = [];
    if (approval.choices.length > 0) {
      for (const choice of approval.choices) {
        out.push({ key: choice.id, label: choice.label ?? decisionText(choice.decision), decision: choice.decision, choice: choice.id });
      }
    } else {
      for (const decision of approval.decisions) out.push({ key: decision, label: decisionText(decision), decision: decision, choice: null });
    }
    // The plain allow leads, a lasting one beside it, deny last.
    const allows = out.filter((option: AnswerOption) => option.decision !== 'deny');
    const denies = out.filter((option: AnswerOption) => option.decision === 'deny');
    return allows.concat(denies);
  }

  private shownPlanMode(): string | null {
    const request = this.request();
    const modes = request !== null && request.approval !== null ? request.approval.runModes : [];
    if (this.planModeFor === this.requestId() && modes.indexOf(this.planMode) >= 0) return this.planMode;
    return modes.length > 0 ? modes[0] : null;
  }

  private requestId(): string {
    const request = this.request();
    if (request === null) return '';
    if (request.approval !== null) return request.approval.requestId;
    return request.question !== null ? request.question.requestId : '';
  }

  // The answers picked so far, for the request on screen only.
  private picks(): Map<string, string[]> {
    return this.pickedFor === this.requestId() ? this.picked : new Map<string, string[]>();
  }

  private toggle(entry: QuestionEntry, option: QuestionOption): void {
    const value = option.id ?? option.label;
    const next = new Map<string, string[]>(this.picks());
    this.pickedFor = this.requestId();
    const now = next.get(entry.id) ?? [];
    if (entry.multiSelect) next.set(entry.id, now.indexOf(value) >= 0 ? now.filter((each: string) => each !== value) : now.concat([value]));
    else {
      next.set(entry.id, [value]);
      if (entry.freeTextField !== null) next.delete(entry.freeTextField);
    }
    this.picked = next;
  }

  private chosen(entry: QuestionEntry, option: QuestionOption): boolean {
    const now = this.picks().get(entry.id) ?? [];
    return now.indexOf(option.id ?? option.label) >= 0;
  }

  private typed(entry: QuestionEntry): string {
    if (entry.freeTextField === null) return '';
    const values = this.picks().get(entry.freeTextField) ?? [];
    return values[0] ?? '';
  }

  private writeAnswer(entry: QuestionEntry, text: string): void {
    const field = entry.freeTextField;
    if (field === null) return;
    const next = new Map<string, string[]>(this.picks());
    this.pickedFor = this.requestId();
    if (text.length > 0) next.set(field, [text]);
    else next.delete(field);
    if (text.trim().length > 0 && !entry.multiSelect && field !== entry.id) next.delete(entry.id);
    this.picked = next;
  }

  private complete(item: ChatItem): boolean {
    const question = item.question;
    if (question === null) return false;
    return question.questions.every((entry: QuestionEntry) => this.typed(entry).trim().length > 0
      || (entry.freeTextField !== entry.id && (this.picks().get(entry.id) ?? []).length > 0));
  }

  private subtitle(): string {
    const conversation = this.conversation();
    if (conversation === null) return '';
    const stage = this.stage();
    const used = stage !== null ? stage.contextUsed : conversation.contextUsed;
    const window = stage !== null ? stage.contextWindow : conversation.contextWindow;
    const context = used !== null && window !== null && window > 0 ? ` · ${say('context_use', Math.round(Math.min(1, used / window) * 100))}` : '';
    return `${where(conversation)}${context}`;
  }

  @Builder
  UserBubble(item: ChatItem) {
    Column({ space: Space.xs }) {
      Text(item.text)
        .fontSize(16)
        .lineHeight(24)
        .fontColor(this.colors.text)
        .copyOption(CopyOptions.LocalDevice)
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(20)
        .backgroundColor(this.colors.userBubble)
        .constraintSize({ maxWidth: '86%' })
      if (item.images.length > 0) {
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.End }) {
          ForEach(item.images, (picture: ChatImage) => {
            ChatImageView({ picture: picture, longSide: 120, session: this.live() })
              .margin({ left: Space.xs, bottom: Space.xs })
          }, (picture: ChatImage) => picture.id)
        }
        .width('100%')
      }
      if (this.delivery(item) !== null) {
        Row({ space: Space.sm }) {
          Text(this.deliveryText(this.delivery(item)!))
            .fontSize(12)
            .fontColor(this.deliveryFailed(this.delivery(item)!) ? this.colors.danger : this.colors.textMuted)
          if (this.deliveryFailed(this.delivery(item)!) && this.operate()) {
            Text($r('app.string.restore_message'))
              .fontSize(12)
              .fontColor(this.colors.accent)
              .onClick(() => {
                const message = this.live().takeBack(this.conversationId, this.delivery(item)!.ref);
                if (message === null) return;
                this.draft = this.draft.length > 0 && message.text.length > 0 ? `${this.draft}\n${message.text}` : this.draft + message.text;
                const held = new Set<string>(this.draftImages.map((each: ChatImage) => each.id));
                this.draftImages = this.draftImages.concat(message.images.filter((each: ChatImage) => !held.has(each.id)));
              })
          }
        }
      } else if (item.delivery === 'undelivered') {
        Text($r('app.string.message_failed'))
          .fontSize(12)
          .fontColor(this.colors.danger)
      }
    }
    .alignItems(HorizontalAlign.End)
    .width('100%')
  }

  private delivery(item: ChatItem): Delivery | null {
    return this.live().delivery(this.conversationId, item.id);
  }

  private deliveryFailed(delivery: Delivery): boolean {
    return delivery.phase === 'failed' || delivery.phase === 'notSent';
  }

  private deliveryText(delivery: Delivery): string {
    const phase = delivery.phase === 'sending' ? say('message_sending') : delivery.phase === 'sent' ? say('message_sent') :
      delivery.phase === 'notSent' ? say('message_not_sent') : say('message_failed');
    return delivery.error !== null ? `${phase} · ${delivery.error}` : phase;
  }

  @Builder
  ToolLine(tool: ToolCall, key: string) {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        Text(toolLabel(tool))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(toolStatus(tool) === 'failed' ? this.colors.danger : this.colors.text)
        Text(relativePath(tool.description ?? tool.title, this.roots()))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (diffCounts(tool) !== null) {
          // Added in green, removed in red, each only where there is any, as the desktop shows them.
          Text() {
            if (diffCounts(tool)!.added > 0) {
              Span(`+${diffCounts(tool)!.added}`)
                .fontColor(this.colors.success)
            }
            if (diffCounts(tool)!.added > 0 && diffCounts(tool)!.removed > 0) {
              Span(' ')
            }
            if (diffCounts(tool)!.removed > 0) {
              Span(`−${diffCounts(tool)!.removed}`)
                .fontColor(this.colors.danger)
            }
          }
          .fontSize(12)
          .fontFamily('monospace')
        }
        if (exitCode(tool) !== null && exitCode(tool) !== 0) {
          Text(`exit ${exitCode(tool)}`)
            .fontSize(12)
            .fontColor(this.colors.danger)
        }
        if (toolStatus(tool) === 'running') {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.colors.text3)
            .accessibilityText($r('app.string.working'))
        } else if (toolStatus(tool) === 'denied') {
          Text($r('app.string.tool_denied')).fontSize(12).fontColor(this.colors.textMuted)
        } else if (toolStatus(tool) === 'interrupted') {
          Text($r('app.string.tool_interrupted')).fontSize(12).fontColor(this.colors.textMuted)
        }
      }
      .width('100%')
      .onClick(() => {
        this.open = this.open === key ? '' : key;
      })
      if (this.open === key) {
        if (tool.input !== null && tool.diffs.length === 0) {
          Text(tool.input.length > 2000 ? `${tool.input.slice(0, 2000)}…` : tool.input)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }
        ForEach(tool.diffs, (diff: ChatDiff) => {
          Text(`${diff.path}\n${diff.patch.length > 4000 ? diff.patch.slice(0, 4000) + '…' : diff.patch}`)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }, (diff: ChatDiff, index: number) => `${index}:${diff.path}`)
        if (tool.images.length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(tool.images, (picture: ChatImage) => {
              ChatImageView({ picture: picture, longSide: 160, session: this.live() })
                .margin({ right: Space.xs, bottom: Space.xs })
            }, (picture: ChatImage) => picture.id)
          }
          .width('100%')
        }
        if (tool.output !== null) {
          Text(tool.output.length > 4000 ? `${tool.output.slice(0, 4000)}…` : tool.output)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.textMuted)
            .copyOption(CopyOptions.LocalDevice)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }
      }
    }
    .width('100%')
  }

  @Builder
  Tools(row: ChatRow) {
    Column({ space: Space.sm }) {
      if (row.tools.length === 1) {
        this.ToolLine(row.tools[0], row.key)
      } else {
        Row({ space: Space.sm }) {
          if (this.open === row.key) {
            SymbolGlyph($r('sys.symbol.chevron_down'))
              .fontSize(14)
              .fontColor([this.colors.textMuted])
          } else {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([this.colors.textMuted])
          }
          Text(runSummary(row.tools))
            .fontSize(14)
            .fontColor(this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (row.tools.some((tool: ToolCall) => tool.status === 'running')) {
            LoadingProgress()
              .width(16)
              .height(16)
              .color(this.colors.text3)
          }
        }
        .width('100%')
        .accessibilityGroup(true)
        .accessibilityDescription(this.open === row.key ? $r('app.string.collapse') : $r('app.string.expand'))
        .onClick(() => {
          this.open = this.open === row.key ? '' : row.key;
        })
        if (this.open === row.key) {
          ForEach(row.tools, (tool: ToolCall, index: number) => {
            this.ToolLine(tool, `${row.key}/${index}`)
          }, (tool: ToolCall, index: number) => `${row.key}/${index}:${tool.status}`)
        }
      }
    }
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.md)
    .border({ width: 1, color: this.colors.border })
  }

  @Builder
  Item(item: ChatItem) {
    if (item.kind === 'user') {
      this.UserBubble(item)
    } else if (item.kind === 'assistant') {
      Column({ space: Space.xs }) {
        MarkdownView({ text: this.shownText(item) })
        if (this.foreign(item)) {
          this.TranslateBar(item)
        }
      }
      .width('100%')
      .onVisibleAreaChange([0.0, 0.2], (isExpanding: boolean, currentRatio: number) => {
        if (isExpanding && currentRatio > 0) this.autoTranslate(item);
      })
    } else if (item.kind === 'reasoning') {
      Column({ space: Space.xs }) {
        Text(`${say('thinking')} ${this.open === item.id ? '▾' : '▸'}`)
          .fontSize(13)
          .fontColor(this.colors.text3)
        if (this.open === item.id) {
          Text(item.text)
            .fontSize(14)
            .fontColor(this.colors.textMuted)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .onClick(() => {
        this.open = this.open === item.id ? '' : item.id;
      })
    } else if (item.approval !== null) {
      Row({ space: Space.sm }) {
        Text(relativePath(item.approval.title, this.roots()))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(2)
          .layoutWeight(1)
        Text(resolutionText(item.approval.resolution))
          .fontSize(12)
          .fontColor(item.approval.resolution === 'denied' || item.approval.resolution === 'cancelled' ? this.colors.textMuted : this.colors.success)
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
    } else if (item.question !== null) {
      Row({ space: Space.sm }) {
        Text(item.question.questions.length > 0 ? item.question.questions[0].question : '')
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(2)
          .layoutWeight(1)
        Text(resolutionText(item.question.resolution))
          .fontSize(12)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
    } else if (item.turn !== null) {
      Text(turnText(item.turn, Date.now()))
        .fontSize(12)
        .fontColor(item.turn.state === 'completed' ? this.colors.text3 : item.turn.state === 'interrupted' ? this.colors.waiting : this.colors.danger)
        .width('100%')
    } else if (item.notice !== null) {
      if (item.text === CONTEXT_COMPACTED) {
        Text(`—— ${say('context_compacted')} ——`)
          .fontSize(12)
          .fontColor(this.colors.text3)
          .textAlign(TextAlign.Center)
          .width('100%')
      } else {
        Column({ space: Space.sm }) {
          Text(readableNotice(item.text, Date.now()))
            .fontSize(13)
            .fontColor(item.notice.level === 'error' ? this.colors.danger : item.notice.level === 'warning' ? this.colors.waiting : this.colors.textMuted)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
          if (item.notice.retry && this.operate()) {
            Button(item.notice.retryStops ? $r('app.string.stop_and_retry') : $r('app.string.reconnect_and_retry'))
              .fontSize(13)
              .backgroundColor(this.colors.raised)
              .fontColor(this.colors.text)
              .onClick(() => {
                this.live().retryTurn(this.conversationId, item.stageId, item.id);
              })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
    } else if (item.usageLimit !== null) {
      Text(usageLimitText(item.usageLimit, Date.now()))
        .fontSize(13)
        .fontColor(item.usageLimit.status === 'continued' ? this.colors.textMuted : this.colors.waiting)
        .width('100%')
    } else if (item.kind === 'todos') {
      Column({ space: Space.xs }) {
        Text($r('app.string.todos_progress', item.todos.filter((todo) => todo.status === 'completed').length, item.todos.length))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.text)
        ForEach(item.todos, (todo: Todo, index: number) => {
          this.ChecklistLine(todo)
        }, (todo: Todo, index: number) => `${index}:${todo.status}:${todo.content}`)
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
    }
  }

  @Builder
  Row(row: ChatRow) {
    if (row.kind === 'turn') {
      Row({ space: Space.sm }) {
        AgentAvatar({ agent: this.conversation() !== null ? this.conversation()!.agent : '', side: 22 })
        Text(this.conversation() !== null ? agentName(this.conversation()!.agent) : '')
          .fontSize(TypeSize.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      .margin({ top: Space.xs })
    } else if (row.kind === 'working') {
      this.Working()
    } else if (row.kind === 'tools') {
      this.Tools(row)
    } else if (row.item !== null) {
      this.Item(row.item)
    }
  }

  // One step of the agent's checklist: done ticked and struck through, the one under way arrowed and
  // read as the agent words it then, the rest as rings.
  @Builder
  ChecklistLine(todo: Todo) {
    Row({ space: Space.sm }) {
      SymbolGlyph(todo.status === 'completed' ? $r('sys.symbol.checkmark_circle') : todo.status === 'in_progress' ? $r('sys.symbol.dot_circle') : $r('sys.symbol.circle_dashed'))
        .fontSize(15)
        .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), this.motion && todo.status === 'completed' ? 1 : -1)
        .fontColor([todo.status === 'completed' ? this.colors.success : todo.status === 'in_progress' ? this.colors.running : this.colors.text3])
      Text(todo.status === 'in_progress' && todo.activeForm !== null ? todo.activeForm : todo.content)
        .fontSize(14)
        .fontColor(todo.status === 'completed' ? this.colors.text3 : this.colors.text)
        .decoration({ type: todo.status === 'completed' ? TextDecorationType.LineThrough : TextDecorationType.None })
        .layoutWeight(1)
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  // Above the input, as the desktop's dock: how far along the agent's checklist is while steps
  // remain, and how many of the conversation's to-dos are left; each opens its list.
  @Builder
  DockChips() {
    Row({ space: Space.sm }) {
      if (this.checklist().length > 0) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.list_bullet'))
            .fontSize(13)
            .fontColor([this.colors.running])
          Text(`${checklistDone(this.checklist())}/${this.checklist().length}`)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
          if (currentStep(this.checklist()) !== null) {
            Text(currentStep(this.checklist())!)
              .fontSize(12)
              .fontColor(this.colors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
        }
        .layoutWeight(1)
        .height(30)
        .padding({ left: Space.md, right: Space.md })
        .borderRadius(Radius.pill)
        .backgroundColor(this.colors.surface)
        .border({ width: 0.5, color: this.colors.border })
        .accessibilityGroup(true)
        .accessibilityText(say('todos_agent_list'))
        .onClick(() => {
          this.checklistShown = true;
        })
        .bindSheet(this.checklistShown && !this.locked, this.ChecklistSheet(), {
          height: SheetSize.MEDIUM,
          title: { title: $r('app.string.todos_agent_list') },
          backgroundColor: this.colors.bg,
          onDisappear: () => {
            this.checklistShown = false;
          }
        })
      }
      if (this.live().todosShown() && this.todoGroups().length > 0) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.checkmark_square_on_square'))
            .fontSize(13)
            .fontColor([openTodoCount(this.todoGroups()) > 0 ? this.colors.waiting : this.colors.success])
            .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), this.motion ? openTodoCount(this.todoGroups()) : -1)
          Text(openTodoCount(this.todoGroups()) > 0 ? `${say('todos_panel_title')} ${openTodoCount(this.todoGroups())}` : say('todos_all_finished'))
            .fontSize(12)
            .fontColor(this.colors.text)
            .maxLines(1)
        }
        .height(30)
        .padding({ left: Space.md, right: Space.md })
        .borderRadius(Radius.pill)
        .backgroundColor(this.colors.surface)
        .border({ width: 0.5, color: this.colors.border })
        .accessibilityGroup(true)
        .onClick(() => {
          this.todosShown = true;
        })
        .bindSheet(this.todosShown && !this.locked, this.TodosSheet(), {
          height: SheetSize.LARGE,
          title: { title: $r('app.string.todos_panel_title') },
          backgroundColor: this.colors.bg,
          onDisappear: () => {
            this.todosShown = false;
          }
        })
      }
    }
    .width('100%')
  }

  @Builder
  ChecklistSheet() {
    Scroll() {
      Column({ space: Space.sm }) {
        Text(currentStep(this.checklist()) !== null ? say('todos_current_step', currentStep(this.checklist())!) : say('todos_all_done'))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.text)
        ForEach(this.checklist(), (todo: Todo, index: number) => {
          this.ChecklistLine(todo)
        }, (todo: Todo, index: number) => `${index}:${todo.status}:${todo.content}`)
      }
      .alignItems(HorizontalAlign.Start)
      .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Auto)
  }

  // The conversation's to-dos as the computer's inspector shows them: what the agent wrote down for
  // the user and what the user added, by group. A switch at the top shows what is left or what is
  // ticked, never both: a tick moves the item to the other side. A phone that operates ticks them;
  // adding, editing and removing stay on the computer.
  @Builder
  TodosSheet() {
    Column({ space: Space.md }) {
      Row({ space: Space.sm }) {
        this.TodoSide('open')
        this.TodoSide('done')
      }
      .width('100%')
      .padding({ left: Space.lg, right: Space.lg })
      Scroll() {
        Column({ space: Space.md }) {
          if (this.todoGroups().length === 0) {
            Text($r('app.string.todos_empty'))
              .fontSize(14)
              .fontColor(this.colors.textMuted)
          } else if (todoView(this.todoGroups(), this.todoSide).length === 0) {
            Text(this.todoSide === 'done' ? $r('app.string.todos_none_done') : $r('app.string.todos_all_finished'))
              .fontSize(14)
              .fontColor(this.colors.textMuted)
              .padding({ top: Space.md })
          }
          ForEach(todoView(this.todoGroups(), this.todoSide), (view: TodoView) => {
            this.TodoGroupCard(view)
          }, (view: TodoView) => `${this.todoSide}:${view.group.id}:${view.group.updatedAt}:${view.group.items.map((item: TodoEntry) => item.done ? '1' : '0').join('')}`)
        }
        .alignItems(HorizontalAlign.Start)
        .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Auto)
    }
    .width('100%')
    .height('100%')
  }

  // One side of the switch: what is left, or what is ticked, with how many. Its count is read as it
  // draws (a builder's arguments are taken once), so a tick changes both sides' numbers.
  private todoSideLabel(side: string): string {
    return side === 'done' ? say('todos_side_done', doneTodoCount(this.todoGroups())) : say('todos_side_open', openTodoCount(this.todoGroups()));
  }

  @Builder
  TodoSide(side: string) {
    Text(this.todoSideLabel(side))
      .fontSize(14)
      .fontWeight(this.todoSide === side ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.todoSide === side ? this.colors.accentText : this.colors.textMuted)
      .height(34)
      .padding({ left: Space.lg, right: Space.lg })
      .borderRadius(Radius.pill)
      .backgroundColor(this.todoSide === side ? this.colors.accent : this.colors.raised)
      .accessibilityText(this.todoSideLabel(side))
      .accessibilityDescription(this.todoSide === side ? say('current') : '')
      .onClick(() => {
        if (this.todoSide !== side) {
          tap();
          this.todoSide = side;
        }
      })
  }

  @Builder
  TodoGroupCard(view: TodoView) {
    Column({ space: Space.sm }) {
      Row({ space: Space.sm }) {
        Checkbox({ name: view.group.id, group: `group:${view.group.id}` })
          .select(todoGroupDone(view.group))
          .selectedColor(this.colors.accent)
          .width(20)
          .height(20)
          .enabled(this.operate())
          .accessibilityText(todoGroupDone(view.group) ? say('todos_mark_undone') : say('todos_mark_done'))
          .onChange((value: boolean) => {
            if (value !== todoGroupDone(view.group)) this.checkTodo(view.group.id, null, value);
          })
        Column({ space: 2 }) {
          Text(view.group.title)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(todoGroupDone(view.group) ? this.colors.text3 : this.colors.text)
          if (view.group.note !== null && view.group.note.length > 0) {
            Text(view.group.note)
              .fontSize(12)
              .fontColor(this.colors.textMuted)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Text(`${view.group.items.filter((item: TodoEntry) => item.done).length}/${view.group.items.length}`)
          .fontSize(12)
          .fontFamily('monospace')
          .fontColor(this.colors.text3)
      }
      .width('100%')
      ForEach(view.items, (item: TodoEntry) => {
        Row({ space: Space.sm }) {
          Checkbox({ name: item.id, group: `items:${view.group.id}` })
            .select(item.done)
            .selectedColor(this.colors.accent)
            .width(18)
            .height(18)
            .enabled(this.operate())
            .accessibilityText(item.done ? say('todos_mark_undone') : say('todos_mark_done'))
            .onChange((value: boolean) => {
              if (value !== item.done) this.checkTodo(view.group.id, item.id, value);
            })
          Text(item.text)
            .fontSize(14)
            .fontColor(item.done ? this.colors.text3 : this.colors.text)
            .decoration({ type: item.done ? TextDecorationType.LineThrough : TextDecorationType.None })
            .layoutWeight(1)
          // Ticked, it says so in place of who it falls to: nothing is asked of anyone any more.
          Text(item.done ? $r('app.string.todos_item_done') : item.owner === 'agent' ? $r('app.string.todos_agent_can_do') : $r('app.string.todos_needs_you'))
            .fontSize(11)
            .fontColor(item.done ? this.colors.success : item.owner === 'agent' ? this.colors.running : this.colors.waiting)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(Radius.pill)
            .backgroundColor(item.done ? this.colors.raised : item.owner === 'agent' ? this.colors.runningSoft : this.colors.waitingSoft)
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: 28 })
        .opacity(item.done ? 0.7 : 1)
      }, (item: TodoEntry) => `${item.id}:${item.done}`)
    }
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.lg)
    .backgroundColor(this.colors.surface)
  }

  // While a turn runs, at the end of the conversation, as the desktop's working line: what the agent
  // is at, and what it has out in the background. With the turn over and only background work out,
  // that is the step itself. One piece is named, with its stop; several open a list.
  @Builder
  Working() {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        LoadingProgress()
          .width(18)
          .height(18)
          .color(this.colors.textMuted)
        Text(this.onlyBackground() && this.backgroundOut().length > 0 ? say('background_running', this.workingOut())
          : this.conversation() !== null && this.conversation()!.doing !== null ? this.conversation()!.doing! : say('working'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .width('100%')
      if (this.backgroundOut().length > 0) {
        Row({ space: Space.sm }) {
          Text(this.onlyBackground() ? this.backgroundDetail() : `${say('background_out', this.workingOut())}${this.backgroundDetail().length > 0 ? ' · ' + this.backgroundDetail() : ''}`)
            .fontSize(12)
            .fontColor(this.soonLimit() !== null ? this.colors.waiting : this.colors.text3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.backgroundOut().length === 1 && this.stoppable(this.backgroundOut()[0])) {
            this.StopButton(this.backgroundOut()[0])
          } else if (this.backgroundOut().length > 1) {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([this.colors.text3])
          }
        }
        .width('100%')
        .padding({ left: 26 })
        .accessibilityGroup(this.backgroundOut().length > 1)
        .onClick(() => {
          if (this.backgroundOut().length > 1) this.backgroundShown = true;
        })
        .bindSheet(this.backgroundShown && !this.locked, this.BackgroundSheet(), {
          height: SheetSize.MEDIUM,
          title: { title: $r('app.string.background_list_title') },
          backgroundColor: this.colors.bg,
          onDisappear: () => {
            this.backgroundShown = false;
          }
        })
      }
    }
    .width('100%')
  }

  // What is out, named when it is one piece, counted by kind when several.
  private workingOut(): string {
    const work = this.backgroundOut();
    return work.length === 1 ? backgroundLabel(work[0].tool) : backgroundCount(work);
  }

  // For one piece: how long it has run and, for a command, when its time limit falls; for several,
  // the nearest limit once it is close enough to warn of.
  private backgroundDetail(): string {
    const work = this.backgroundOut();
    if (work.length === 1) {
      const at = limitAt(work[0]);
      return at === null ? ranFor(work[0], this.now) : `${ranFor(work[0], this.now)} · ${limitText(at, this.now)}`;
    }
    const soon = this.soonLimit();
    return soon === null ? '' : limitText(soon, this.now);
  }

  private soonLimit(): number | null {
    let nearest: number | null = null;
    for (const work of this.backgroundOut()) {
      const at = limitAt(work);
      if (at !== null && (nearest === null || at < nearest)) nearest = at;
    }
    return nearest !== null && nearest - this.now <= LIMIT_SOON_MS ? nearest : null;
  }

  @Builder
  StopButton(work: BackgroundWork) {
    Text(this.live().stoppingWork(this.conversationId, work.item.id) ? $r('app.string.background_stopping') : $r('app.string.background_stop'))
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.live().stoppingWork(this.conversationId, work.item.id) ? this.colors.text3 : this.colors.danger)
      .padding({ left: Space.sm, right: Space.sm, top: 3, bottom: 3 })
      .borderRadius(Radius.pill)
      .backgroundColor(this.live().stoppingWork(this.conversationId, work.item.id) ? this.colors.raised : this.colors.dangerSoft)
      .accessibilityText(say('background_stop_named', backgroundLabel(work.tool)))
      .enabled(!this.live().stoppingWork(this.conversationId, work.item.id))
      .onClick(() => this.stopWork(work))
  }

  // Every piece of background work, a row each: what it is, how long it has run, the command itself,
  // and when its time limit falls; a stop where the agent lets the chat stop it.
  @Builder
  BackgroundSheet() {
    Scroll() {
      Column({ space: Space.sm }) {
        ForEach(this.backgroundOut(), (work: BackgroundWork) => {
          Row({ space: Space.md }) {
            Column({ space: 2 }) {
              Text(backgroundLabel(work.tool))
                .fontSize(15)
                .fontColor(this.colors.text)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(limitAt(work) !== null ? `${ranFor(work, this.now)} · ${limitText(limitAt(work)!, this.now)}` : ranFor(work, this.now))
                .fontSize(12)
                .fontColor(limitAt(work) !== null && limitAt(work)! - this.now <= LIMIT_SOON_MS ? this.colors.waiting : this.colors.textMuted)
              if (isBackgroundCommand(work.tool)) {
                Text(bareCommand(work.tool.input ?? work.tool.title))
                  .fontSize(12)
                  .fontFamily('monospace')
                  .fontColor(this.colors.textMuted)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            if (this.stoppable(work)) {
              this.StopButton(work)
            }
          }
          .width('100%')
          .padding(Space.md)
          .borderRadius(Radius.lg)
          .backgroundColor(this.colors.surface)
        }, (work: BackgroundWork) => `${work.item.id}:${work.tool.status}:${this.live().stoppingWork(this.conversationId, work.item.id)}:${Math.floor(this.now / 1000)}`)
      }
      .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Auto)
  }

  @Builder
  ApprovalDock() {
    Column({ space: Space.md }) {
      Text($r('app.string.needs_approval'))
        .fontSize(13)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.waiting)
      Scroll() {
        Column({ space: Space.sm }) {
          Text(isCommandRequest(this.request()!.approval!.tool) && this.request()!.approval!.detail !== null ? this.request()!.approval!.detail! : relativePath(this.request()!.approval!.title, this.roots()))
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.text)
            .width('100%')
          if (isPlanApproval(this.request()!) && this.request()!.approval!.detail !== null) {
            Column() {
              MarkdownView({ text: this.request()!.approval!.detail! })
            }
            .padding(Space.md)
            .borderRadius(Radius.md)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
          } else if (isCommandRequest(this.request()!.approval!.tool)) {
            Text(relativePath(this.request()!.approval!.title, this.roots()))
              .fontSize(13)
              .fontFamily('monospace')
              .fontColor(this.colors.text)
              .padding(Space.sm)
              .borderRadius(Radius.sm)
              .backgroundColor(this.colors.codeBg)
              .width('100%')
          } else if (this.request()!.approval!.detail !== null) {
            Text(relativePath(this.request()!.approval!.detail!, this.roots()))
              .fontSize(13)
              .fontColor(this.colors.textMuted)
              .width('100%')
          }
          if (this.request()!.approval!.reason !== null) {
            Text(this.request()!.approval!.reason!)
              .fontSize(13)
              .fontColor(this.colors.textMuted)
              .width('100%')
          }
          if (isPlanApproval(this.request()!) && this.request()!.approval!.runModes.length > 0 && this.operate()) {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.request()!.approval!.runModes, (mode: string) => {
                Text(modeName(this.conversation() !== null ? this.conversation()!.agent : '', mode))
                  .fontSize(13)
                  .fontColor(this.shownPlanMode() === mode ? this.colors.accent : this.colors.text)
                  .padding({ left: Space.md, right: Space.md, top: 6, bottom: 6 })
                  .margin({ right: Space.sm, bottom: Space.sm })
                  .borderRadius(Radius.pill)
                  .backgroundColor(this.shownPlanMode() === mode ? this.colors.accentSoft : this.colors.raised)
                  .onClick(() => {
                    this.planMode = mode;
                    this.planModeFor = this.requestId();
                  })
              }, (mode: string) => `${this.request()!.approval!.requestId}:${mode}:${this.shownPlanMode()}`)
            }
          }
        }
      }
      .constraintSize({ maxHeight: 320 })
      .scrollBar(BarState.Auto)
      if (this.operate()) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.answers(this.request()!), (option: AnswerOption, index: number) => {
            Button(option.label)
              .opacity(this.busy === option.key ? 0.5 : 1)
              .fontSize(14)
              .enabled(this.busy.length === 0)
              .backgroundColor(index === 0 && option.decision !== 'deny' ? this.colors.accent : this.colors.raised)
              .fontColor(index === 0 && option.decision !== 'deny' ? this.colors.accentText : this.colors.text)
              .margin({ right: Space.sm, bottom: Space.sm })
              .onClick(() => {
                this.answer(this.request()!, option);
              })
          }, (option: AnswerOption) => `${this.request()!.approval!.requestId}:${option.key}:${this.busy}`)
        }
      } else {
        Text($r('app.string.view_only'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(Space.lg)
    .borderRadius(Radius.lg)
    .backgroundColor(this.colors.surface)
    .border({ width: 1, color: this.colors.border })
    .transition(dockIn())
  }

  @Builder
  QuestionDock() {
    Column({ space: Space.md }) {
      Text($r('app.string.asks_you'))
        .fontSize(13)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.waiting)
      Scroll() {
        Column({ space: Space.md }) {
          ForEach(this.request()!.question!.questions, (entry: QuestionEntry) => {
            Column({ space: Space.sm }) {
              Text(entry.question)
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.text)
                .width('100%')
              ForEach(entry.options, (option: QuestionOption) => {
                Column({ space: 2 }) {
                  Text(option.label)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.text)
                  if (option.description !== null) {
                    Text(option.description)
                      .fontSize(13)
                      .fontColor(this.colors.textMuted)
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%')
                .padding(Space.md)
                .borderRadius(Radius.md)
                .backgroundColor(this.chosen(entry, option) ? this.colors.accentSoft : this.colors.raised)
                .onClick(() => {
                  if (this.operate()) this.toggle(entry, option);
                })
              }, (option: QuestionOption) => `${entry.id}:${option.id ?? option.label}:${this.chosen(entry, option)}`)
              if (entry.freeTextField !== null) {
                TextInput({ text: this.typed(entry), placeholder: $r('app.string.write_own_answer') })
                  .width('100%')
                  .fontSize(TypeSize.body)
                  .fontColor(this.colors.text)
                  .placeholderColor(this.colors.textMuted)
                  .backgroundColor(this.colors.raised)
                  .borderRadius(Radius.md)
                  .maxLength(2000)
                  .enabled(this.operate() && this.busy.length === 0)
                  .onChange((value: string) => this.writeAnswer(entry, value))
              }
            }
          }, (entry: QuestionEntry) => `${this.request()!.question!.requestId}:${entry.id}`)
        }
      }
      .constraintSize({ maxHeight: 360 })
      if (this.operate()) {
        Button($r('app.string.submit_answer'))
          .width('100%')
          .enabled(this.busy.length === 0 && this.complete(this.request()!))
          .backgroundColor(this.colors.accent)
          .fontColor(this.colors.accentText)
          .onClick(() => {
            this.submitAnswers(this.request()!);
          })
      } else {
        Text($r('app.string.view_only'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(Space.lg)
    .borderRadius(Radius.lg)
    .backgroundColor(this.colors.surface)
    .border({ width: 1, color: this.colors.border })
    .transition(dockIn())
  }

  private agent(): string {
    const conversation = this.conversation();
    return conversation === null ? '' : conversation.agent;
  }

  private chip(): string {
    const stage = this.stage();
    const shown = this.shown();
    if (stage === null || shown === null) return say('options');
    const model = stage.models.find((each) => each.id === shown.model);
    const parts: string[] = [];
    const label = model !== undefined ? model.label : shown.model;
    if (label !== null && label.length > 0) parts.push(label);
    if (shown.permissionMode !== null) parts.push(modeName(this.agent(), shown.permissionMode));
    return parts.length > 0 ? parts.join(' · ') : say('options');
  }

  private efforts(): string[] {
    const stage = this.stage();
    const shown = this.shown();
    if (stage === null || shown === null) return [];
    const model = stage.models.find((each) => each.id === shown.model);
    return model !== undefined ? model.efforts : [];
  }

  private providerChoices(): ModelProvider[] {
    const agent = this.agent();
    return this.live().providers.filter((provider: ModelProvider) => providerServes(provider, agent));
  }

  private currentProvider(): string | null {
    const conversation = this.conversation();
    return conversation === null ? null : conversation.modelProvider;
  }

  // The agent's own configuration first, then each provider that serves it.
  private providerOptions(): ProviderOption[] {
    const out: ProviderOption[] = [{ id: null, name: say('own_configuration') }];
    for (const provider of this.providerChoices()) out.push({ id: provider.id, name: provider.name });
    return out;
  }

  private providerName(): string {
    const conversation = this.conversation();
    const id = conversation === null ? null : conversation.modelProvider;
    if (id === null) return say('own_configuration');
    const found = this.providerChoices().find((provider: ModelProvider) => provider.id === id);
    return found !== undefined ? found.name : say('provider_unavailable');
  }

  // A provider is picked while the agent is between turns, and never for one Antumi manages.
  private providerLocked(): boolean {
    const conversation = this.conversation();
    if (conversation === null) return true;
    return conversation.managed || conversation.starting || (conversation.sessionId !== null && conversation.turn !== 'idle');
  }

  private handOffOffered(): boolean {
    const conversation = this.conversation();
    return conversation !== null && this.live().canHandOff() && handOffable(conversation);
  }

  private showsProvider(): boolean {
    return this.live().providersSupported() && agentTakesProviders(this.agent());
  }

  private pickOption(option: string, value: string): void {
    this.live().setOption(this.conversationId, option, value);
    this.picking = '';
  }

  private pickProvider(provider: string | null): void {
    this.picking = '';
    this.optionsOpen = false;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.provider'),
      message: $r('app.string.provider_switch_confirm'),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.switch_provider'),
        action: () => {
          this.live().switchProvider(this.conversationId, provider);
        }
      }
    });
  }

  // What a row shows and whether it opens, read as it draws: a builder's arguments are taken once.
  private optionValue(picking: string): string {
    const stage = this.stage();
    const shown = this.shown();
    if (picking === 'provider') return this.providerName();
    if (stage === null || shown === null) return '';
    if (picking === 'mode') return shown.permissionMode !== null ? modeName(this.agent(), shown.permissionMode) : '';
    if (picking === 'model') {
      const model = stage.models.find((each) => each.id === shown.model);
      return model !== undefined ? model.label : shown.model ?? '';
    }
    return shown.effort !== null ? effortName(shown.effort) : say('agent_default');
  }

  private optionEnabled(picking: string): boolean {
    if (picking === 'provider') return !this.providerLocked();
    const stage = this.stage();
    return picking !== 'mode' || (stage !== null && stage.permissionModes.length > 0);
  }

  @Builder
  OptionRow(title: Resource, picking: string) {
    Row({ space: Space.md }) {
      Text(title)
        .fontSize(16)
        .fontColor(this.colors.text)
      Text(this.optionValue(picking))
        .fontSize(14)
        .fontColor(this.colors.textMuted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.End)
        .layoutWeight(1)
      if (this.optionEnabled(picking)) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.text3])
      }
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    .opacity(this.optionEnabled(picking) ? 1 : 0.6)
    .onClick(() => {
      if (this.optionEnabled(picking)) this.picking = picking;
    })
  }

  @Builder
  Choice(label: string, detail: string | null, chosen: boolean, action: () => void) {
    Row({ space: Space.md }) {
      Column({ space: 2 }) {
        Text(label)
          .fontSize(16)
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
          .fontSize(18)
          .fontColor([this.colors.accent])
      }
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
    .accessibilityGroup(true)
    .accessibilityDescription(chosen ? say('current') : '')
    .onClick(action)
  }

  @Builder
  OptionsSheet() {
    Scroll() {
      Column({ space: Space.md }) {
        if (this.picking === '') {
          if (this.handOffOffered()) {
            Column() {
              Row({ space: Space.md }) {
                Column({ space: 2 }) {
                  Text($r('app.string.agent'))
                    .fontSize(16)
                    .fontColor(this.colors.text)
                  Text($r('app.string.hand_off_action'))
                    .fontSize(13)
                    .fontColor(this.colors.textMuted)
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
                Text(agentName(this.agent()))
                  .fontSize(14)
                  .fontColor(this.colors.textMuted)
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(14)
                  .fontColor([this.colors.text3])
              }
              .width('100%')
              .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
              .onClick(() => {
                this.optionsOpen = false;
                if (this.pathStack !== null) this.pathStack.pushPathByName('handoff', this.conversationId);
              })
            }
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
          }
          if (this.showsProvider()) {
            Column() {
              this.OptionRow($r('app.string.provider'), 'provider')
            }
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            if (this.providerLocked() && !(this.conversation() !== null && this.conversation()!.managed)) {
              Text($r('app.string.options_busy'))
                .fontSize(13)
                .fontColor(this.colors.textMuted)
                .padding({ left: Space.xs })
            }
          }
          if (this.stage() !== null) {
            Column() {
              this.OptionRow($r('app.string.permission_mode'), 'mode')
              if (this.stage()!.models.length > 0) {
                this.OptionRow($r('app.string.model'), 'model')
              }
              if (this.efforts().length > 0) {
                this.OptionRow($r('app.string.effort'), 'effort')
              }
            }
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
          }
        } else {
          Column() {
            if (this.picking === 'mode' && this.stage() !== null) {
              ForEach(this.stage()!.permissionModes, (mode: string) => {
                this.Choice(modeName(this.agent(), mode), null, mode === this.shown()!.permissionMode, () => this.pickOption('permissionMode', mode))
              }, (mode: string) => `${mode}:${this.shown()!.permissionMode}`)
            } else if (this.picking === 'model' && this.stage() !== null) {
              ForEach(this.stage()!.models, (model: ChatModel) => {
                this.Choice(model.label, model.description, model.id === this.shown()!.model, () => this.pickOption('model', model.id))
              }, (model: ChatModel) => `${model.id}:${this.shown()!.model}`)
            } else if (this.picking === 'effort') {
              ForEach(this.efforts(), (effort: string) => {
                this.Choice(effortName(effort), null, effort === this.shown()!.effort, () => this.pickOption('effort', effort))
              }, (effort: string) => `${effort}:${this.shown()!.effort}`)
            } else if (this.picking === 'provider') {
              ForEach(this.providerOptions(), (option: ProviderOption) => {
                this.Choice(option.name, null, option.id === this.currentProvider(), () => this.pickProvider(option.id))
              }, (option: ProviderOption) => `${option.id ?? ''}:${this.currentProvider() ?? ''}`)
            }
          }
          .borderRadius(Radius.lg)
          .backgroundColor(this.colors.surface)
          if (this.picking === 'provider') {
            Text($r('app.string.configure_providers_on_computer'))
              .fontSize(13)
              .fontColor(this.colors.textMuted)
              .padding({ left: Space.xs })
          }
          Button($r('app.string.back'))
            .backgroundColor(this.colors.raised)
            .fontColor(this.colors.text)
            .onClick(() => {
              this.picking = '';
            })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
    }
    .align(Alignment.Top)
  }

  // What the @word or /word offers, above the input: a tap puts it in.
  @Builder
  PickList() {
    List({ space: 0 }) {
      ForEach(this.suggestions, (pick: Suggestion) => {
        ListItem() {
          Row({ space: Space.sm }) {
            SymbolGlyph(this.pickIcon(pick.kind))
              .fontSize(16)
              .fontColor([pick.kind === 'agent' || pick.kind === 'squad' ? this.colors.accent : this.colors.textMuted])
            Column({ space: 1 }) {
              Text(pick.kind === 'command' || pick.kind === 'skill' || pick.kind === 'saved' ? `/${pick.name}` : pick.name)
                .fontSize(14)
                .fontFamily(pick.kind === 'file' || pick.kind === 'directory' ? 'monospace' : undefined)
                .fontColor(this.colors.text)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (pick.detail.length > 0) {
                Text(pick.detail)
                  .fontSize(12)
                  .fontColor(this.colors.textMuted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            if (pick.kind === 'saved' || pick.kind === 'skill' || pick.kind === 'agent' || pick.kind === 'squad') {
              Text(this.pickTag(pick.kind))
                .fontSize(11)
                .fontColor(this.colors.text3)
            }
          }
          .width('100%')
          .padding({ left: Space.sm, right: Space.sm, top: 6, bottom: 6 })
          .accessibilityGroup(true)
          .onClick(() => this.choose(pick))
        }
      }, (pick: Suggestion) => `${pick.kind}:${pick.name}:${pick.detail}`)
    }
    .width('100%')
    .constraintSize({ maxHeight: 220 })
    .scrollBar(BarState.Off)
    .borderRadius(Radius.md)
    .backgroundColor(withAlpha(this.colors.raised, 0.6))
    .backgroundBlurStyle(BlurStyle.COMPONENT_THICK)
    .transition(dockIn())
  }

  private pickIcon(kind: string): Resource {
    if (kind === 'directory') return $r('sys.symbol.folder');
    if (kind === 'file') return $r('sys.symbol.doc_plaintext');
    if (kind === 'agent') return $r('sys.symbol.person');
    if (kind === 'squad') return $r('sys.symbol.person_2');
    if (kind === 'saved') return $r('sys.symbol.star');
    return $r('sys.symbol.chevron_right');
  }

  private pickTag(kind: string): string {
    if (kind === 'saved') return say('pick_saved');
    if (kind === 'skill') return say('pick_skill');
    if (kind === 'agent') return say('pick_agent');
    return say('pick_squad');
  }

  @Builder
  Composer() {
    Column({ space: Space.sm }) {
      if (this.stage() !== null && this.stage()!.queue.length > 0) {
        Column({ space: Space.xs }) {
          Text($r('app.string.queued_messages', this.stage()!.queue.length))
            .fontSize(12)
            .fontColor(this.colors.textMuted)
          ForEach(this.stage()!.queue, (entry: Queued) => {
            Row({ space: Space.sm }) {
              Text(entry.text)
                .fontSize(13)
                .fontColor(this.colors.text)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
              if (entry.held) {
                Text($r('app.string.send_now'))
                  .fontSize(13)
                  .fontColor(this.colors.accent)
                  .onClick(() => {
                    confirmTap();
                    this.live().releaseQueued(this.conversationId, entry.ref);
                  })
              } else if (this.canInsert()) {
                Text($r('app.string.insert_now'))
                  .fontSize(13)
                  .fontColor(this.colors.accent)
                  .accessibilityDescription($r('app.string.insert_now_hint'))
                  .onClick(() => {
                    confirmTap();
                    this.live().insertQueued(this.conversationId, entry.ref);
                  })
              }
              Text($r('app.string.cancel'))
                .fontSize(13)
                .fontColor(this.colors.accent)
                .onClick(() => {
                  tap();
                  this.live().cancelQueued(this.conversationId, entry.ref);
                })
            }
            .width('100%')
          }, (entry: Queued) => `${entry.ref}:${entry.held}`)
        }
        .width('100%')
      }
      if (this.draftImages.length > 0 || this.uploading > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.draftImages, (picture: ChatImage) => {
            Stack({ alignContent: Alignment.TopEnd }) {
              ChatImageView({ picture: picture, longSide: 56, session: this.live() })
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark'))
                  .fontSize(10)
                  .fontColor([this.colors.bg])
              }
              .width(20)
              .height(20)
              .backgroundColor(this.colors.text)
              .accessibilityText($r('app.string.remove_image'))
              .onClick(() => this.removeImage(picture.id))
            }
            .margin({ right: Space.sm, bottom: Space.xs })
          }, (picture: ChatImage) => picture.id)
          if (this.uploading > 0) {
            Column() {
              LoadingProgress()
                .width(24)
                .height(24)
                .color(this.colors.textMuted)
            }
            .width(56)
            .height(56)
            .justifyContent(FlexAlign.Center)
            .borderRadius(Radius.md)
            .backgroundColor(this.colors.raised)
            .accessibilityText($r('app.string.uploading'))
          }
        }
        .width('100%')
      }
      if (this.suggestions.length > 0 && this.trigger() !== null) {
        this.PickList()
      }
      TextArea({ text: this.draft, placeholder: this.canInsert() ? $r('app.string.insert_placeholder') : this.turnRunning() ? $r('app.string.queue_placeholder') : $r('app.string.message_placeholder'), controller: this.inputController })
        .fontSize(TypeSize.body)
        .fontColor(this.colors.text)
        .placeholderColor(this.colors.text3)
        .backgroundColor(Color.Transparent)
        .padding({ left: Space.xs, right: Space.xs, top: 0, bottom: 0 })
        .constraintSize({ minHeight: 28, maxHeight: 150 })
        .width('100%')
        .onChange((value: string) => {
          // Typing at the end keeps the caret there, whether or not the keyboard reports it.
          const atEnd = this.caret >= this.draft.length;
          this.draft = value;
          if (atEnd) this.caret = value.length;
          this.lookUp();
        })
        .onTextSelectionChange((start: number, end: number) => {
          if (start !== end) return;
          this.caret = end;
          this.lookUp();
        })
      Row({ space: Space.sm }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus'))
            .fontSize(18)
            .fontColor([this.colors.text])
        }
        .width(36)
        .height(36)
        .backgroundColor(this.colors.raised)
        .accessibilityText($r('app.string.add_image'))
        .onClick(() => {
          this.addPhotos();
        })
        if (this.stage() !== null) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.slider_horizontal_2_square'))
              .fontSize(14)
              .fontColor([this.colors.textMuted])
            // Squeezed (the 「立刻插入」 beside it takes room), the words give way, not the arrow.
            Text(this.chip())
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)
            SymbolGlyph($r('sys.symbol.chevron_down'))
              .fontSize(12)
              .fontColor([this.colors.textMuted])
              .flexShrink(0)
          }
          .height(30)
          .padding({ left: Space.md, right: Space.md })
          .borderRadius(Radius.pill)
          .backgroundColor(this.colors.raised)
          .clip(true)
          .accessibilityGroup(true)
          .accessibilityText(say('options'))
          .accessibilityDescription(this.chip())
          .onClick(() => {
            this.picking = '';
            this.optionsOpen = true;
          })
          .bindSheet(this.optionsOpen && !this.locked, this.OptionsSheet(), {
            height: SheetSize.MEDIUM,
            title: { title: $r('app.string.options') },
            backgroundColor: this.colors.bg,
            onDisappear: () => {
              this.optionsOpen = false;
              this.picking = '';
            }
          })
          .layoutWeight(1)
          .constraintSize({ maxWidth: 260 })
        }
        Blank()
        if (this.canInsert() && this.hasDraft()) {
          Button($r('app.string.insert_now'))
            .height(36)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .backgroundColor(this.colors.accentSoft)
            .padding({ left: Space.md, right: Space.md })
            .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
            .accessibilityDescription($r('app.string.insert_now_hint'))
            .transition(dockIn())
            .onClick(() => this.send(true))
        }
        if (this.turnRunning() && this.draft.trim().length === 0 && this.draftImages.length === 0) {
          Button() {
            SymbolGlyph($r('sys.symbol.square_fill'))
              .fontSize(14)
              .fontColor([this.colors.bg])
          }
          .width(36)
          .height(36)
          .backgroundColor(this.colors.text)
          .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
          .accessibilityText($r('app.string.stop'))
          .onClick(() => {
            confirmTap();
            this.live().interrupt(this.conversationId);
          })
        } else {
          Button() {
            SymbolGlyph($r('sys.symbol.arrow_up'))
              .fontSize(18)
              .fontColor([this.hasDraft() ? this.colors.accentText : this.colors.text3])
              .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), this.motion && this.hasDraft() ? 1 : -1)
          }
          .width(36)
          .height(36)
          .accessibilityText($r('app.string.send'))
          .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
          .enabled(this.hasDraft())
          .backgroundColor(this.hasDraft() ? this.colors.accent : this.colors.sunken)
          .onClick(() => this.send())
        }
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: Space.md, right: Space.md, top: Space.md, bottom: Space.sm })
    .borderRadius(Radius.xl)
    // A solid colour, from the first frame to the last: a blur of what scrolls behind it, or a shadow, costs
    // a frame each while the page slides in, and a switch from one to the other afterwards shows as a flash.
    .backgroundColor(this.colors.surface)
    .border({ width: 0.5, color: this.colors.border })
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.Bottom }) {
    Column() {
      if (this.conversation() === null) {
        Text($r('app.string.no_such_conversation'))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .padding(Space.xl)
      } else {
        List({ space: Space.md, scroller: this.scroller }) {
          if (this.chat() !== null && this.chat()!.before !== null) {
            ListItem() {
              Text($r('app.string.load_older'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.text)
                .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.sm })
                .borderRadius(Radius.pill)
                .backgroundColor(this.colors.raised)
                .onClick(() => {
                  this.live().loadOlder(this.conversationId);
                })
            }
            .width('100%')
          }
          LazyForEach(this.source, (row: ChatRow) => {
            ListItem() {
              this.Row(row)
            }
          }, (row: ChatRow) => `${row.key}:${row.version}`)
        }
        // Built only on screen and two rows either side: each row cached is laid out in the first frame.
        .cachedCount(2)
        // The source follows the chat as the page draws.
        .id(`rows-${this.refreshRows() >= 0 ? this.conversationId : ''}`)
        .layoutWeight(1)
        .width('100%')
        .padding({ left: Space.lg, right: Space.lg })
        // Under the floating dock, the last message stays clear of it; under the glass title bar, the
        // first one (the bar overlays the page where the phone has the system's glass).
        .contentEndOffset(this.dockHeight)
        .contentStartOffset(TITLE_BAR_HEIGHT)
        .stackFromEnd(true)
        .scrollBar(BarState.Off)
        if (this.live().notice !== null) {
          Text(this.live().notice)
            .fontSize(13)
            .fontColor(this.colors.danger)
            .padding({ left: Space.lg, right: Space.lg, top: Space.xs })
            .width('100%')
            .onClick(() => this.live().dismissNotice())
        }
      }
    }
    .width('100%')
    .height('100%')
    if (this.conversation() !== null) {
      this.Dock()
    }
    }
    .width('100%')
    .height('100%')
    }
    .title(this.titleOf(), { barStyle: BarStyle.STACK, backgroundColor: withAlpha(this.colors.bg, 0.6), backgroundBlurStyle: BlurStyle.COMPONENT_THICK, systemMaterial: barGlass() })
    .backgroundColor(this.colors.bg)
    .onShown(() => {
      if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
      this.readyTimer = setTimeout(() => this.openRows(), 450);
    })
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }

  // What sits under the messages: the chips, a request waiting on the user, and the input. It floats
  // over the list's bottom, frosted, the messages scrolling under it.
  @Builder
  Dock() {
        Column({ space: Space.sm }) {
          if (this.checklist().length > 0 || (this.live().todosShown() && this.todoGroups().length > 0)) {
            this.DockChips()
          }
          if (this.request() !== null && this.request()!.approval !== null) {
            this.ApprovalDock()
          }
          if (this.request() !== null && this.request()!.question !== null) {
            this.QuestionDock()
          }
          if (this.conversation()!.parentId !== null) {
            Text($r('app.string.delegated_hint'))
              .fontSize(13)
              .fontColor(this.colors.textMuted)
          } else if (this.operate()) {
            this.Composer()
          } else if (this.live().access() === 'view') {
            Text($r('app.string.view_only'))
              .fontSize(13)
              .fontColor(this.colors.textMuted)
          }
        }
        .width('100%')
        .padding({ left: Space.md, right: Space.md, top: Space.xs, bottom: Space.md })
        .onAreaChange((_: Area, area: Area) => {
          const height = Number(area.height);
          if (Math.abs(height - this.dockHeight) > 1) this.dockHeight = height;
        })
  }

  private titleOf(): NavDestinationCommonTitle {
    const conversation = this.conversation();
    const main = conversation !== null && conversation.title.length > 0 ? conversation.title : say('untitled');
    return { main: main, sub: this.subtitle() };
  }
}
