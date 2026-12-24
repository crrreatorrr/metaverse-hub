import {
  ACCOUNT_MADE,
  AuthError,
  EMAIL_RULE,
  OFFLINE,
  PASSWORD_MIN,
  PASSWORD_TEXT,
  SESSION_ENDED,
  USERNAME_RULE,
  askedThisTab,
  chooseGuest,
  guestHasAccount,
  guestThisTab,
  logIn,
  lookReadFrom,
  normalizeUsername,
  passwordFits,
  rememberedUsername,
  reopen,
  signUp,
  takeEndedLogin,
  takeSignedOutNotice,
  unopenedAccount,
  type HubEntry,
  type SignedIn,
} from './auth';
import { EMAIL_HINT, RESET_OFF, askForLink, resetAvailable } from './reset';
import '@fontsource/press-start-2p/latin-400.css';
import '@fontsource/vt323/latin-400.css';
import './login.css';
import './signin.css';
import { PAD, PAD_TUNING, createPadReader, loadMoveStick } from './core/gamepad';
import { createPadFocus } from './core/pad-focus';
import { SERVER_SILENT_TEXT } from './core/launch-errors';
import { audio } from './audio';

/**
 * Sign-up / log-in gate. It is plain DOM and does not import Three.js, so it paints
 * and takes input while the plaza chunk and its models download behind it. The hub
 * awaits `gate.entry`, reports load progress, and calls `ready()` after its first
 * frame. The gate leaves once both sides are done; until then it shows the V token.
 *
 * `boot.ts` says what it shows: the plaza's own question (`open`), the sign-in for a game
 * (signin.ts) or a password reset (reset.ts). The last two use `form` and `card`, and load no plaza.
 */
export interface Gate {
  readonly entry: Promise<HubEntry>;
  /** Who enters the plaza? The caller starts loading it at the same time. */
  open(start?: PlazaLogin): void;
  form(options: GateForm): void;
  card(options: GateCard): void;
  isOpen(): boolean;
  progress(fraction: number): void;
  ready(): void;
  failed(message: string): void;
}

/** Asks for the log-in with this name filled in, whoever is remembered. */
export interface PlazaLogin {
  username: string;
  notice: string;
  /** Good news: not in the red of an error. */
  good?: boolean;
  /** The same in fewer words, for short screens. */
  short?: string;
}

/** The sign-up / log-in form for somebody else than the plaza. */
export interface GateForm {
  mode: Mode;
  username?: string;
  title: string;
  lede: string;
  /** Above the form: why the player is asked. */
  notice?: string;
  /** Under the lede. Short screens get the short words, so that the button under the form stays in sight. */
  note: Record<Mode, { long: string; short: string }>;
  /** Takes the place of "Continue as guest". */
  leave: GateButton;
  done(account: SignedIn): void;
}

export interface GateButton {
  label: string;
  /** Said last, and stressed: an account name. */
  name?: string;
  main?: boolean;
  run(): void;
}

/** One question to the player, with its buttons and at most one text field. */
export interface GateCard {
  /** On the ribbon. */
  ribbon: string;
  title: string;
  text?: string;
  error?: string;
  /** The card belongs to the open form, so the way out under that form stays. */
  overForm?: boolean;
  field?: {
    label: string;
    hint: string;
    value?: string;
    newPassword?: boolean;
    submit: string;
    busy: string;
    /** Shows the next card, or throws what to say here. */
    send(value: string): Promise<void>;
  };
  buttons: GateButton[];
}

export type Mode = 'signup' | 'login';
type Field = 'username' | 'password' | 'email';

const COPY: Record<Mode, { title: string; lede: string; submit: string; busy: string }> = {
  signup: {
    title: 'New game',
    lede: 'Pick a name to keep your Relics and Verse on any device.',
    submit: 'Create account',
    busy: 'Creating account…',
  },
  login: {
    title: 'Continue',
    lede: 'Log in to pick up where you left off.',
    submit: 'Log in',
    busy: 'Logging in…',
  },
};

const HINTS: Record<Field, string> = {
  username: '3–20 letters, numbers, _ or -',
  password: `At least ${PASSWORD_MIN} characters`,
  // Until the hub has said that it can send mail.
  email: EMAIL_HINT.off,
};

const LEAVE_MS = 650;
const READY_BEAT_MS = 350;
/** Back from a game (`#from=<game>`): the player has seen the gate already, so no beat. */
const returning = (): boolean => /(?:^#|[#&])from=/.test(window.location.hash);

function el<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Login markup is missing #${id}`);
  return node;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function createGate(): Gate {
  const root = el('login', HTMLElement);
  const formView = el('login-form-view', HTMLElement);
  const loadView = el('login-loading', HTMLElement);
  const title = el('login-title', HTMLElement);
  const lede = el('login-lede', HTMLElement);
  const form = el('login-form', HTMLFormElement);
  const tabs = [el('login-tab-signup', HTMLButtonElement), el('login-tab-login', HTMLButtonElement)];
  const inputs: Record<Field, HTMLInputElement> = {
    username: el('login-username', HTMLInputElement),
    password: el('login-password', HTMLInputElement),
    email: el('login-email', HTMLInputElement),
  };
  const hints: Record<Field, HTMLElement> = {
    username: el('login-username-hint', HTMLElement),
    password: el('login-password-hint', HTMLElement),
    email: el('login-email-hint', HTMLElement),
  };
  const emailField = el('login-email-field', HTMLElement);
  const reveal = el('login-reveal', HTMLButtonElement);
  const error = el('login-error', HTMLElement);
  const submit = el('login-submit', HTMLButtonElement);
  const guestButton = el('login-guest', HTMLButtonElement);
  const actions = el('login-actions', HTMLElement);
  const loadTitle = el('login-loading-title', HTMLElement);
  const loadNote = el('login-loading-note', HTMLElement);
  const bar = el('login-bar', HTMLElement);
  const reload = el('login-reload', HTMLButtonElement);
  const foot = el('login-foot', HTMLElement);
  const footText = el('login-foot-text', HTMLElement);
  const footPct = el('login-foot-pct', HTMLElement);

  // Made here, not in the page: every realm's page has the same form (hub/ and realm/<id>/).
  const notice = make('p', 'login-error login-notice');
  notice.setAttribute('role', 'alert');
  formView.prepend(notice);
  const note = make('p', 'login-note');
  lede.after(note);
  const forgot = make('button', 'login-link', 'Forgot password?');
  forgot.type = 'button';
  const forgotNote = make('p', 'login-note');
  forgotNote.setAttribute('role', 'alert');
  error.before(forgot, forgotNote);
  const goOn = make('button', 'login-guest');
  goOn.type = 'button';
  guestButton.before(goOn);
  const cardView = make('div', 'login-view login-card');
  cardView.hidden = true;
  formView.after(cardView);

  /** Set while the form signs somebody in for a game. Null: the plaza's own form. */
  let visitor: GateForm | null = null;
  /** The plaza is loading, or has loaded, behind the gate. */
  let plaza = false;
  let mode: Mode = 'signup';
  let open = true;
  let busy = false;
  /** The name on "Continue as kenji". */
  let offered = '';
  /** The log-in under way. */
  let attempt: AbortController | null = null;
  let entered = false;
  let worldReady = false;
  let worldError = '';
  let shown = 0;
  let resolveEntry: (entry: HubEntry) => void = () => undefined;
  const entry = new Promise<HubEntry>((resolve) => {
    resolveEntry = resolve;
  });

  document.body.classList.add('gated');

  function setMode(next: Mode): void {
    mode = next;
    root.dataset.mode = next;
    for (const tab of tabs) {
      const on = tab.dataset.mode === next;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    title.textContent = visitor?.title ?? COPY[next].title;
    lede.textContent = visitor?.lede ?? COPY[next].lede;
    say(note, visitor?.note[next].long ?? '', visitor?.note[next].short);
    submit.textContent = COPY[next].submit;
    emailField.hidden = next !== 'signup';
    inputs.email.required = next === 'signup';
    inputs.password.autocomplete = next === 'signup' ? 'new-password' : 'current-password';
    forgot.hidden = next !== 'login';
    clearErrors();
  }

  /** One of the two is shown (signin.css), so a screen reader also hears it once. */
  function say(target: HTMLElement, long: string, short = long): void {
    if (short === long) target.textContent = long;
    else target.replaceChildren(make('span', 'login-long', long), make('span', 'login-short', short));
  }

  function clearErrors(): void {
    error.textContent = '';
    notice.textContent = '';
    forgotNote.textContent = '';
    for (const field of Object.keys(inputs) as Field[]) setFieldError(field, '');
  }

  function setFieldError(field: Field, message: string): void {
    const input = inputs[field];
    const hint = hints[field];
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    hint.textContent = message || HINTS[field];
    hint.classList.toggle('is-error', Boolean(message));
  }

  function validate(): Field | null {
    clearErrors();
    let first: Field | null = null;
    const flag = (field: Field, message: string) => {
      setFieldError(field, message);
      first ??= field;
    };
    const username = normalizeUsername(inputs.username.value);
    if (!username) flag('username', 'Pick a username.');
    else if (!USERNAME_RULE.test(username)) flag('username', 'Use 3–20 letters, numbers, _ or -.');
    if (!inputs.password.value) flag('password', 'Enter a password.');
    else if (mode === 'signup' && !passwordFits(inputs.password.value)) flag('password', PASSWORD_TEXT);
    if (mode === 'signup') {
      const email = inputs.email.value.trim();
      if (!email) flag('email', 'Add a backup email.');
      else if (!EMAIL_RULE.test(email)) flag('email', 'That email does not look right.');
    }
    return first;
  }

  function setBusy(next: boolean): void {
    busy = next;
    root.toggleAttribute('data-busy', next);
    submit.textContent = next ? COPY[mode].busy : COPY[mode].submit;
    submit.disabled = next;
    forgot.disabled = next;
    // The way back to a game stays open: the hub may take 12 s to not answer.
    guestButton.disabled = next && !visitor;
    goOn.disabled = next;
    for (const tab of tabs) tab.disabled = next;
    for (const input of Object.values(inputs)) input.readOnly = next;
  }

  /** Once the guest of this page has become an account, whoever goes on as a guest is a new one. */
  function nameGuestButton(): void {
    guestButton.textContent = visitor?.leave.label ?? (unopenedAccount() ? 'Continue as a new guest' : 'Continue as guest');
  }

  /** Nobody can go on as a guest from a game's form, or should once the guest of this page has become an account. */
  function withoutGuest(message: string): string {
    return (visitor || unopenedAccount()) && message === OFFLINE ? SERVER_SILENT_TEXT : message;
  }

  function showForm(next: Mode, message = '', { good = false, short }: Pick<PlazaLogin, 'good' | 'short'> = {}): void {
    setMode(next);
    root.dataset.view = 'form';
    formView.hidden = false;
    actions.hidden = false;
    nameGuestButton();
    // A guest has pressed "Sign up or log in", and this browser remembers an account: it opens with a tap, not by itself.
    offered = !visitor && askedThisTab() ? rememberedUsername() : '';
    goOn.hidden = !offered;
    goOn.replaceChildren('Continue as ', make('strong', 'login-name', offered));
    loadView.hidden = true;
    cardView.hidden = true;
    foot.hidden = !plaza;
    if (message) say(notice, message, short);
    notice.classList.toggle('is-good', good);
    const target = inputs.username.value ? inputs.password : inputs.username;
    window.setTimeout(() => target.focus({ preventScroll: true }), 60);
  }

  function showCard(card: GateCard): void {
    // Only the way back to the game leaves the form while the hub is answering. The card's own buttons do not wait for it.
    if (attempt) {
      attempt.abort();
      setBusy(false);
    }
    root.dataset.view = 'card';
    formView.hidden = true;
    loadView.hidden = true;
    actions.hidden = !card.overForm;
    foot.hidden = !(card.overForm && plaza);
    title.textContent = card.ribbon;
    const heading = make('h2', 'login-card-title', card.title);
    heading.tabIndex = -1;
    const text = make('p', 'login-card-text', card.text);
    text.hidden = !card.text;
    const alert = make('p', 'login-error');
    alert.setAttribute('role', 'alert');
    const row = make('div', 'login-card-buttons');
    const buttons = card.buttons.map((spec) => {
      const button = make('button', spec.main ? 'login-submit login-go' : 'login-guest', spec.label);
      button.type = 'button';
      if (spec.name) button.append(' ', make('strong', 'login-name', spec.name));
      button.addEventListener('click', () => {
        if (busy) return;
        audio.play('ui_confirm');
        spec.run();
      });
      return button;
    });
    row.append(...buttons);
    const field = card.field ? cardField(card.field, alert, buttons) : null;
    cardView.replaceChildren(heading, text, ...(field ? [field.form] : [alert]), row);
    cardView.hidden = false;
    cardView.scrollTop = 0;
    (field?.input ?? heading).focus({ preventScroll: true });
    // Set once it is on the page, so a screen reader reads it out.
    if (card.error) alert.textContent = card.error;
  }

  function cardField(field: NonNullable<GateCard['field']>, alert: HTMLElement, buttons: HTMLButtonElement[]) {
    const form = make('form', 'login-form');
    form.noValidate = true;
    const box = make('div', 'login-field');
    const label = make('label', 'login-label', field.label);
    const input = make('input', 'login-input');
    input.id = 'login-card-input';
    label.htmlFor = input.id;
    input.value = field.value ?? '';
    input.spellcheck = false;
    input.required = true;
    const hint = make('p', 'login-hint', field.hint);
    hint.id = 'login-card-hint';
    hint.hidden = !field.hint;
    input.setAttribute('aria-describedby', hint.id);
    box.append(label);
    if (field.newPassword) {
      input.type = 'password';
      input.autocomplete = 'new-password';
      const show = make('button', 'login-reveal', 'Show');
      show.type = 'button';
      show.setAttribute('aria-pressed', 'false');
      show.setAttribute('aria-label', 'Show password');
      bindReveal(show, input);
      const secret = make('div', 'login-secret');
      secret.append(input, show);
      box.append(secret);
    } else {
      input.autocomplete = 'username';
      input.autocapitalize = 'none';
      input.maxLength = 254;
      box.append(input);
    }
    box.append(hint);
    const send = make('button', 'login-submit', field.submit);
    send.type = 'submit';
    keepFocus(send);
    form.append(box, alert, send);

    const wait = (on: boolean): void => {
      busy = on;
      root.toggleAttribute('data-busy', on);
      send.textContent = on ? field.busy : field.submit;
      input.readOnly = on;
      for (const button of [send, ...buttons]) button.disabled = on;
    };
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy) return;
      alert.textContent = '';
      input.removeAttribute('aria-invalid');
      wait(true);
      void field.send(input.value).catch((failure: unknown) => {
        audio.play('ui_error');
        alert.textContent = failure instanceof Error ? failure.message : 'Something went wrong. Try again.';
        if (failure instanceof AuthError && failure.field !== 'form') input.setAttribute('aria-invalid', 'true');
        input.focus();
      }).finally(() => wait(false));
    });
    return { form, input };
  }

  function showLoading(heading: string, note = ''): void {
    root.dataset.view = 'loading';
    formView.hidden = true;
    cardView.hidden = true;
    actions.hidden = true;
    loadView.hidden = false;
    foot.hidden = true;
    title.textContent = 'Loading';
    loadTitle.textContent = heading;
    if (note) loadNote.textContent = note;
    paintProgress();
  }

  function enter(next: HubEntry, heading: string): void {
    if (entered) return;
    entered = true;
    resolveEntry(next);
    if (worldReady) {
      leave();
      return;
    }
    showLoading(heading);
  }

  function enterAccount(account: SignedIn, heading: string): void {
    // The plaza behind the form has read the last player's name and look. Load it again without them.
    if (lookReadFrom && lookReadFrom !== account.userId && rememberedUsername() === account.username) {
      showLoading(heading);
      window.location.reload();
      return;
    }
    enter(account, heading);
  }

  function leave(): void {
    if (!open) return;
    open = false;
    // Silent for a remembered account that entered before any click or key (audio still locked).
    audio.play('ui_login_enter');
    root.dataset.view = 'leaving';
    document.body.classList.remove('gated');
    window.setTimeout(() => {
      root.hidden = true;
    }, LEAVE_MS);
  }

  function paintProgress(): void {
    const pct = Math.round(shown * 100);
    // The bar fills in whole blocks: 20 blocks of 5%.
    bar.style.setProperty('--fill', String(Math.floor(pct / 5) / 20));
    bar.setAttribute('aria-valuenow', String(pct));
    footPct.textContent = `${pct}%`;
    if (worldError) {
      loadNote.textContent = worldError;
      footText.textContent = worldError;
      return;
    }
    if (worldReady) {
      loadNote.textContent = 'Plaza ready';
      footText.textContent = 'Plaza ready';
      foot.dataset.state = 'ready';
      return;
    }
    loadNote.textContent = `Loading the plaza… ${pct}%`;
    footText.textContent = 'Plaza loading in the background';
  }

  async function onSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy || entered) return;
    const invalid = validate();
    if (invalid) {
      audio.play('ui_error');
      inputs[invalid].focus();
      return;
    }
    audio.play('ui_confirm');
    setBusy(true);
    const before = unopenedAccount();
    const { signal: left } = (attempt = new AbortController());
    try {
      const account = mode === 'signup'
        ? await signUp(inputs.username.value, inputs.password.value, inputs.email.value, { left })
        : await logIn(inputs.username.value, inputs.password.value, { left });
      inputs.password.value = '';
      if (visitor) visitor.done(account);
      else enterAccount(account, mode === 'signup' ? `Welcome, ${account.username}` : `Welcome back, ${account.username}`);
    } catch (failure) {
      if (left.aborted) return;
      const message = failure instanceof Error ? failure.message : 'Something went wrong. Try again.';
      nameGuestButton();
      audio.play('ui_error');
      if (failure instanceof AuthError && failure.field !== 'form') {
        setFieldError(failure.field, message);
        inputs[failure.field].focus();
      } else {
        const made = unopenedAccount();
        // Not when this very press has made the account: these words are its own.
        const wrong = made === before && failure instanceof AuthError && (failure.status === 401 || failure.status === 404);
        // The sign-up went through, and only the log-in after it is missing.
        if (made === normalizeUsername(inputs.username.value) && !wrong) say(error, ACCOUNT_MADE.long, ACCOUNT_MADE.short);
        else error.textContent = withoutGuest(message);
        // The message and the button under it are the end of the form. In a low window they are below the edge.
        formView.scrollTop = formView.scrollHeight;
      }
    } finally {
      attempt = null;
      setBusy(false);
    }
  }

  // A browser cuts a pasted password at `maxlength` without a word, and the next log-in fails. The form
  // says what is wrong with it instead (`validate`).
  inputs.password.removeAttribute('maxlength');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      if (busy) return;
      const next = tab.dataset.mode === 'login' ? 'login' : 'signup';
      if (next !== mode) audio.play('ui_tab');
      setMode(next);
    });
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const other = tabs.find((candidate) => candidate !== tab);
      if (!other || busy) return;
      other.focus();
      audio.play('ui_tab');
      setMode(other.dataset.mode === 'login' ? 'login' : 'signup');
    });
  }
  /** Says what the email is for, once somebody signs up. Asking takes a login, so a page that is only looked at does not ask. */
  let emailHintAsked = false;
  function askEmailHint(): void {
    if (emailHintAsked || mode !== 'signup') return;
    emailHintAsked = true;
    void resetAvailable().then((available) => {
      if (!available) return;
      HINTS.email = EMAIL_HINT.on;
      if (!inputs.email.hasAttribute('aria-invalid')) hints.email.textContent = HINTS.email;
    });
  }
  for (const input of Object.values(inputs)) input.addEventListener('input', askEmailHint);
  inputs.email.addEventListener('focus', askEmailHint);

  async function onForgot(): Promise<void> {
    forgotNote.textContent = '';
    forgot.disabled = true;
    forgot.textContent = 'One moment…';
    const available = await resetAvailable();
    forgot.textContent = 'Forgot password?';
    forgot.disabled = busy;
    // The player may have gone on meanwhile.
    if (busy || formView.hidden || mode !== 'login') return;
    if (available) askForLink(gate, { identifier: inputs.username.value, toLogin: () => showForm('login') });
    else forgotNote.textContent = RESET_OFF;
  }
  forgot.addEventListener('click', () => {
    audio.play('ui_confirm');
    void onForgot();
  });

  inputs.username.addEventListener('input', () => {
    const lower = inputs.username.value.toLowerCase();
    if (lower === inputs.username.value) return;
    // Setting the value moves the caret to the end.
    const { selectionStart, selectionEnd } = inputs.username;
    inputs.username.value = lower;
    inputs.username.setSelectionRange(selectionStart, selectionEnd);
  });
  for (const field of Object.keys(inputs) as Field[]) {
    inputs[field].addEventListener('input', () => {
      if (inputs[field].hasAttribute('aria-invalid')) setFieldError(field, '');
    });
  }
  function bindReveal(button: HTMLButtonElement, input: HTMLInputElement): void {
    button.addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      button.textContent = showing ? 'Show' : 'Hide';
      button.setAttribute('aria-pressed', String(!showing));
      audio.play('ui_toggle');
      input.focus();
    });
  }
  bindReveal(reveal, inputs.password);
  form.addEventListener('submit', (event) => {
    void onSubmit(event);
  });
  // On short windows a field's hint shows only while that field has focus (login.css). Pressing the
  // submit button would take the focus, fold the hint and slide the button out from under the
  // pointer, so the click never landed. Keep the focus where it is; the click still submits.
  function keepFocus(button: HTMLButtonElement): void {
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
  }
  keepFocus(submit);
  keepFocus(forgot);
  guestButton.addEventListener('click', () => {
    if (visitor) {
      audio.play('ui_confirm');
      visitor.leave.run();
      return;
    }
    if (!busy && !entered) audio.play('ui_confirm');
    if (!busy) enter(chooseGuest(), 'Entering as a guest');
  });
  goOn.addEventListener('click', () => {
    if (busy || entered) return;
    audio.play('ui_confirm');
    // Another tab may have signed out or switched since: ask again, now with that name.
    if (rememberedUsername() === offered) void openRemembered();
    else showForm(mode);
  });
  reload.addEventListener('click', () => {
    window.location.reload();
  });

  async function start(login?: PlazaLogin): Promise<void> {
    if (login) {
      inputs.username.value = login.username;
      showForm('login', login.notice, login);
      return;
    }
    // Said once, or not at all: another account may be the remembered one by now.
    const signedOut = takeSignedOutNotice();
    const ended = takeEndedLogin();
    if (guestThisTab() && !guestHasAccount()) {
      enter({ kind: 'guest' }, 'Entering as a guest');
      return;
    }
    const remembered = askedThisTab() ? '' : rememberedUsername();
    if (!remembered) {
      // Whoever has just signed out has an account. Their name does not stay on the form, also when the login was over by then.
      if (ended && !signedOut) inputs.username.value = ended;
      const notice = signedOut || (ended && SESSION_ENDED);
      showForm(notice ? 'login' : 'signup', notice);
      return;
    }
    await openRemembered();
  }

  async function openRemembered(): Promise<void> {
    const remembered = rememberedUsername();
    inputs.username.value = remembered;
    showLoading(`Welcome back, ${remembered}`, 'Signing you in…');
    try {
      const account = await reopen();
      if (account) {
        enterAccount(account, `Welcome back, ${account.username}`);
        return;
      }
      showForm('login', SESSION_ENDED);
    } catch (failure) {
      showForm('login', failure instanceof Error ? withoutGuest(failure.message) : '');
    }
  }

  paintProgress();

  // Controller (docs/controllers.md): the D-pad or the walking stick moves the focus ring and A presses
  // the button under it, so a pad can reach Continue as guest, the tabs and the submit button.
  // Text fields keep focus for a device keyboard. The plaza's own reader latches anything still
  // held when the gate leaves, so this A press does not also jump.
  const moveStick = loadMoveStick();
  const pad = createPadReader(PAD_TUNING, { moveStick: () => moveStick });
  const padFocus = createPadFocus();
  const padLoop = (now: number): void => {
    if (!open) {
      padFocus.clear();
      return;
    }
    const frame = pad.poll(navigator.getGamepads?.() ?? [], now);
    if (frame.connected && !busy) {
      if (frame.nav) padFocus.move(root, frame.nav);
      if (frame.pressed(PAD.A)) padFocus.activate(root);
    }
    window.requestAnimationFrame(padLoop);
  };
  window.requestAnimationFrame(padLoop);
  const dropRing = (): void => padFocus.clear();
  root.addEventListener('pointerdown', dropRing);
  root.addEventListener('keydown', dropRing);

  const gate: Gate = {
    entry,
    open(login) {
      visitor = null;
      plaza = true;
      void start(login);
    },
    form(options) {
      visitor = options;
      inputs.username.value = options.username ?? '';
      inputs.password.value = '';
      showForm(options.mode, options.notice);
    },
    card: showCard,
    isOpen: () => open,
    progress(fraction) {
      if (worldReady || !Number.isFinite(fraction)) return;
      const next = Math.min(0.97, Math.max(shown, fraction));
      if (next === shown) return;
      shown = next;
      paintProgress();
    },
    ready() {
      if (worldReady) return;
      worldReady = true;
      shown = 1;
      paintProgress();
      if (entered) window.setTimeout(leave, returning() ? 0 : READY_BEAT_MS);
    },
    failed(message) {
      worldError = message || 'The plaza failed to load.';
      root.dataset.failed = '';
      reload.hidden = false;
      paintProgress();
    },
  };
  return gate;
}

export const gate = createGate();
