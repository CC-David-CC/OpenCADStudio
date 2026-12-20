// SPDX-License-Identifier: GPL-3.0-or-later

const extensions = ['.dxf', '.dwg'];
const revision = /^[a-f0-9]{64}$/;
const tabId = /^[0-9]+$/;
const basename = path => path.split('/').at(-1);
const extension = name => extensions.find(ext => name.toLowerCase().endsWith(ext));

function filename(value) {
  if (!value || value === '.' || value === '..' || /[\\/:\u0000-\u001f]/.test(value)) {
    throw Error('Enter a file name without slashes or control characters.');
  }
  return value;
}

function workspacePath(value, allowRoot = false) {
  if (typeof value !== 'string') throw Error('Choose a location in My files.');
  const path = value.replace(/^(?:webos:)?\//, '');
  if (allowRoot && path === '') return path;
  path.split('/').forEach(filename);
  if (path === '.app' || path.startsWith('.app/')) throw Error('Choose a location outside app settings.');
  return path;
}

export function mount(host) {
  const owner = host.storage.workspaceOwner();
  const session = host.session();
  const abort = new AbortController();
  const {signal} = abort;
  const tabs = new Map();
  const started = Promise.withResolvers();
  let context, releaseWriter, opening, activeTab, bound;
  let nextOpen = 0;
  let dirty = false, saving = false, writing = false, transferring = false;
  let picking = false;
  let refreshBinding, capture, lateSave = false;
  let lastSaveId = 0;
  const metric = host.w.opencadstudioNewSettings === JSON.stringify({metric:true});

  const element = document.createElement('section');
  element.className = 'window-content opencadstudio-workspace';
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./workspace.css', import.meta.url).href;
  const frame = document.createElement('iframe');
  frame.title = 'OpenCADStudio editor';
  const commands = document.createElement('form');
  commands.className = 'opencadstudio-commands';
  commands.hidden = true;
  const command = document.createElement('input');
  command.type = 'text';
  command.setAttribute('aria-label', 'CAD command or coordinates');
  command.setAttribute('enterkeyhint', 'go');
  command.setAttribute('autocapitalize', 'off');
  command.autocomplete = 'off';
  command.spellcheck = false;
  command.placeholder = 'Command or coordinates';
  command.maxLength = 1024;
  const run = document.createElement('button');
  run.textContent = 'Enter';
  run.type = 'submit';
  const cancel = document.createElement('button');
  cancel.textContent = 'Esc';
  cancel.setAttribute('aria-label', 'Cancel CAD command');
  cancel.type = 'button';
  const saveDrawing = document.createElement('button');
  saveDrawing.textContent = 'Save';
  saveDrawing.type = 'button';
  commands.append(command, run, cancel, saveDrawing);
  const footer = document.createElement('footer');
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = 'Starting OpenCADStudio…';
  const source = document.createElement('a');
  source.href = new URL('./legal/opencadstudio-browser-source.tar.xz', import.meta.url).href;
  source.download = '';
  source.textContent = 'Source';
  const saveDXF = document.createElement('button');
  saveDXF.type = 'button';
  saveDXF.hidden = true;
  saveDXF.textContent = 'Save DXF';
  saveDXF.title = 'Save as DXF in Files. For millimetres, enter INSUNITS and then 4.';
  footer.append(status, saveDXF, source);
  element.append(style, frame, commands, footer);

  let compact = false;
  function updateCommands() {
    const active = typeof activeTab === 'string' && tabId.test(activeTab);
    commands.hidden = !compact || !active;
    saveDXF.hidden = compact || !active;
  }
  const size = new ResizeObserver(([{contentRect}]) => {
    compact = contentRect.width <= 620 || contentRect.height <= 400;
    updateCommands();
  });
  size.observe(element);
  signal.addEventListener('abort', () => size.disconnect(), {once: true});

  function workspace() {
    if (signal.aborted || owner !== host.storage.workspaceOwner() || session !== host.session() || !context?.valid()) {
      throw new DOMException('This Files workspace ended.', 'AbortError');
    }
    if (transferring) throw Error('Files are being transferred.');
    return context.files;
  }

  function send(type, fields, transfer = []) {
    if (signal.aborted) return;
    frame.contentWindow?.postMessage({source: 'opencadstudio-host', type, ...fields}, location.origin, transfer);
  }

  // An asynchronous picker or save can finish after a workspace switch,
  // a click in the terminal, or a new command draft. Leave that focus alone.
  function focusDrawing() {
    const {desktop, w} = host;
    const modal = 'dialog[open],.popup,.popup-backdrop';
    if (signal.aborted || host.signal?.aborted || desktop.active !== w.id ||
        desktop.current !== w.workspace || (w.ownerSub != null && w.ownerSub !== owner) ||
        w.minimized || w.rolled || !frame.isConnected || !document.hasFocus() ||
        frame.closest('[inert],[hidden]') || document.querySelector(modal) ||
        ![document.body, frame, saveDXF, saveDrawing, run, cancel].includes(document.activeElement)) return;
    try { workspace(); } catch { return; }
    // Refocusing an iframe blurs its active canvas in Chromium. Leave an
    // active child control alone, or return from our toolbar to the canvas.
    const editor = frame.contentDocument;
    const canvas = editor?.querySelector('canvas');
    if (!canvas || canvas.closest('[inert],[hidden]') || editor.querySelector(modal)) return;
    const active = editor.activeElement;
    if (active && active !== editor.body && (active !== canvas || document.activeElement === frame)) return;
    canvas.focus({preventScroll:true});
  }

  function report(message) {
    if (!signal.aborted) status.textContent = message;
  }

  // Notify only this account's open Files views after a confirmed save.
  // Their own controllers decide whether the visible folder needs a refresh.
  function announceSave(file) {
    if (!file?.acceptedRevision || signal.aborted || host.signal?.aborted ||
        context.files.temporary || !context.valid() || owner !== host.w.ownerSub ||
        session !== host.session() || owner !== host.storage.workspaceOwner()) return;
    const directory = file.path.split('/').slice(0, -1).join('/');
    for (const other of host.desktop.windows ?? []) {
      if (other.app !== 'files' || other.ownerSub && other.ownerSub !== owner) continue;
      const node = host.desktop.root?.querySelector('[data-window="' + other.id + '"]');
      if ((node?.fileOwner ?? other.ownerSub) !== owner) continue;
      node?.appView?.element?.dispatchEvent(new CustomEvent('webos-account-folder-changed', {
        detail:{directory, owner},
      }));
    }
  }

  function bindActive() {
    workspace();
    const selected = tabs.get(activeTab);
    if (selected === bound) {
      refreshBinding?.();
      return;
    }
    host.desktop.updateAccountFileBinding(host.w, {
      owner,
      path: selected?.path ?? null,
      sha256: selected?.sha256 ?? null,
      ...(selected?.acceptedRevision ? {acceptedRevision:selected.acceptedRevision} : {}),
    });
    bound = selected;
    refreshBinding?.();
  }

  async function pick(foldersOnly = false) {
    workspace();
    const value = await host.storage.pickWorkspaceFile({
      extensions: foldersOnly ? [] : extensions,
      foldersOnly,
      signal,
    });
    workspace();
    return value == null ? null : workspacePath(value, foldersOnly);
  }

  async function open(path, expected, pin) {
    if (!extension(path)) throw Error('Choose a DXF or DWG drawing.');
    const {data, sha256, acceptedRevision} = await workspace().read(path, {signal});
    workspace();
    if (!revision.test(sha256)) throw Error('Files returned an invalid revision.');
    if ((expected && expected !== sha256) || (pin && pin !== acceptedRevision)) throw Error('The drawing changed in Files. Open its current revision.');
    const requestId = String(++nextOpen);
    const name = basename(path);
    const buffer = data.slice().buffer;
    opening = {requestId, path, sha256, acceptedRevision};
    report('Opening ' + name + '…');
    send('ocs:open', {name, buffer, requestId, readOnly: false}, [buffer]);
  }

  async function selectDrawing() {
    if (picking || opening || saving || writing) return;
    picking = true;
    try {
      const path = await pick();
      if (path != null) await open(path);
    } finally {
      picking = false;
      focusDrawing();
    }
  }

  async function save({buffer, format, name, tabId: tab, saveAs}) {
    const ext = '.' + format;
    if (!extensions.includes(ext) || !(buffer instanceof ArrayBuffer) || !buffer.byteLength || !tabId.test(tab)) {
      throw Error('The editor returned an invalid drawing.');
    }
    const previous = tabs.get(tab);
    let path = previous?.path;
    let expected = previous?.sha256;
    if (saveAs || !path || extension(path) !== ext) {
      const folder = await pick(true);
      if (folder == null) throw Error('Save cancelled.');
      const value = name.replace(/\.(dxf|dwg)$/i, '') + (saveAs && previous ? '-copy' : '') + ext;
      if (compact) host.ui.enableKeyboard?.();
      const chosen = await host.ui.prompt('File name', {
        title: 'Save OpenCADStudio drawing',
        value,
        confirmLabel: 'Save',
        signal,
      });
      workspace();
      if (chosen == null) throw Error('Save cancelled.');
      const leaf = filename(chosen.trim());
      if (extension(leaf) && extension(leaf) !== ext) throw Error('Use the ' + ext + ' extension for this format.');
      if (leaf.toLowerCase() === ext) throw Error('Enter a name before the extension.');
      const target = extension(leaf) ? leaf : leaf + ext;
      path = folder ? folder + '/' + target : target;
      path = workspacePath(path);
      expected = null;
    }
    let result;
    try {
      result = await workspace().write(path, new Uint8Array(buffer), expected, {
        signal, previousRevision:expected ? previous.acceptedRevision ?? null : null,
      });
    } catch (error) {
      if (error.status === 409) {
        throw Error(expected ? 'The drawing changed in Files. Use Save As to preserve your edit.' :
          'A drawing already has that name. Choose another name.');
      }
      throw error;
    }
    workspace();
    if (!revision.test(result.sha256)) throw Error('Files did not confirm the save.');
    tabs.set(tab, {path, sha256: result.sha256, acceptedRevision:result.acceptedRevision});
    return basename(path);
  }

  // The browser's ordinary save handshake keeps the drawing dirty on
  // cancellation. The automation API's raw "save" clears it prematurely.
  // Reserve only the next native save ticket for this exact active tab.
  async function saveReviewed(path, file, tab, cancel, guard, verify, admit) {
    const check = () => {
      guard();
      workspace();
      if (cancel.aborted || activeTab !== tab || tabs.get(tab) !== file || writing || picking || opening) {
        throw Error('The active drawing changed.');
      }
    };
    check();
    if (busy() || lateSave) throw Error('Wait for the current save.');
    const waiting = Promise.withResolvers();
    const stop = () => waiting.reject(Error('Save interrupted.'));
    const timeout = setTimeout(stop, 30000);
    let receipt;
    capture = {tab, waiting, next:lastSaveId + 1};
    cancel.addEventListener('abort', stop, {once:true});
    try {
      send('ocs:request-save', {format:'dxf'});
      receipt = await waiting.promise;
      check();
      if (!saving || receipt.format !== 'dxf' || receipt.tabId !== tab || !receipt.saveAs ||
          !(receipt.buffer instanceof ArrayBuffer) || !receipt.buffer.byteLength) throw Error('Invalid drawing.');
      const data = new Uint8Array(receipt.buffer);
      const hash = await crypto.subtle.digest('SHA-256', data);
      check();
      const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      if (file) {
        const latest = await workspace().version(file.path, {signal:cancel});
        check();
        if (latest.sha256 !== file.sha256 || latest.acceptedRevision !== file.acceptedRevision)
          throw Error('The source drawing changed in Files.');
      }
      await verify();
      check();
      const prior = file?.path === path ? file : null;
      admit();
      const result = await workspace().write(path, data, prior?.sha256 ?? null, {
        signal:cancel, previousRevision:prior?.acceptedRevision ?? null,
      });
      check();
      const latest = await workspace().version(path, {signal:cancel});
      check();
      if (result.sha256 !== digest || latest.sha256 !== digest || !result.acceptedRevision ||
          latest.acceptedRevision !== result.acceptedRevision)
        throw Error('Check the drawing in Files.');
      await verify();
      check();
      send('ocs:saved', {saveId:receipt.saveId, ok:true, name:basename(path)});
      receipt = null;
      const deadline = performance.now() + 5000;
      while (saving) {
        if (performance.now() >= deadline) throw Error('The drawing did not confirm the save.');
        await new Promise(resolve => setTimeout(resolve, 16));
        check();
      }
      await verify(true);
      check();
      tabs.set(tab, {path, sha256:digest, acceptedRevision:result.acceptedRevision});
      bindActive();
      announceSave(tabs.get(tab));
      report('Saved ' + basename(path) + ' in Files.');
    } finally {
      clearTimeout(timeout);
      cancel.removeEventListener('abort', stop);
      if (!capture.received) lateSave = true;
      capture = null;
      if (receipt) send('ocs:saved', {saveId:receipt.saveId, ok:false, error:'Save interrupted. Check Files.'});
    }
  }

  async function acceptSave(message) {
    const serial = /^save-([1-9][0-9]*)$/.exec(message.saveId);
    const number = serial ? Number(serial[1]) : 0;
    if (!Number.isSafeInteger(number) || number <= lastSaveId) return;
    lastSaveId = number;
    if (capture || lateSave) {
      if (capture && !capture.received && number === capture.next && capture.tab === message.tabId) {
        capture.received = true;
        capture.waiting.resolve(message);
      } else {
        lateSave = false;
        capture?.waiting.reject(Error('The requested drawing changed.'));
        send('ocs:saved', {saveId:message.saveId, ok:false, error:'Recheck the drawing before saving.'});
      }
      return;
    }
    if (writing || typeof message.saveId !== 'string') return;
    writing = true;
    let name;
    try {
      name = await save(message);
    } catch (error) {
      send('ocs:saved', {saveId: message.saveId, ok: false, error: error.message});
      report(error.message);
    } finally {
      writing = false;
      focusDrawing();
    }
    if (name) {
      send('ocs:saved', {saveId: message.saveId, ok: true, name});
      report('Saved ' + name + ' in Files.');
      try {
        bindActive();
        announceSave(tabs.get(message.tabId));
      } catch (error) { report(error.message); }
    }
  }

  function onMessage(event) {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (data?.source !== 'opencadstudio-embed') return;
    switch (data.type) {
      case 'ocs:ready':
        started.resolve();
        break;
      case 'ocs:state':
        activeTab = data.tabId;
        updateCommands();
        dirty = data.dirty === true;
        saving = data.saving === true;
        if (!opening) bindActive();
        break;
      case 'ocs:request-open':
        selectDrawing().catch(error => report(error.message));
        break;
      case 'ocs:loaded':
        if (opening && opening.requestId === data.requestId && tabId.test(data.tabId)) {
          tabs.set(data.tabId, {path:opening.path, sha256:opening.sha256, acceptedRevision:opening.acceptedRevision});
          opening = null;
          activeTab = data.tabId;
          updateCommands();
          report('Opened ' + data.name + ' from Files.');
          bindActive();
        }
        break;
      case 'ocs:open-ended':
        if (opening && opening.requestId === data.requestId) {
          opening = null;
          bindActive();
        }
        break;
      case 'ocs:save':
        void acceptSave(data);
        break;
      case 'ocs:error':
        capture?.waiting.reject(Error('Save interrupted.'));
        if (typeof data.message === 'string') report(data.message);
        break;
    }
  }

  window.addEventListener('message', event => {
    try { onMessage(event); } catch (error) { report(error.message); }
  }, {signal});
  const timer = setTimeout(() => started.reject(Error('OpenCADStudio did not start.')), 90000);
  started.promise.catch(() => {});
  signal.addEventListener('abort', () => started.reject(signal.reason), {once: true});
  const busy = () => picking || opening || saving || writing || transferring || capture;
  function sendCommand(type, fields) {
    if (commands.hidden || busy()) return false;
    try {
      workspace();
      send(type, fields);
      return true;
    } catch (error) {
      report(error.message);
      return false;
    }
  }

  command.addEventListener('pointerdown', () => host.ui.enableKeyboard?.(), {signal});
  commands.addEventListener('submit', event => {
    event.preventDefault();
    if (sendCommand('ocs:command-entry', {value: command.value})) command.value = '';
  }, {signal});
  function cancelCommand() {
    if (sendCommand('ocs:cancel-command')) command.value = '';
  }
  cancel.addEventListener('click', cancelCommand, {signal});
  command.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    cancelCommand();
  }, {signal});
  saveDrawing.addEventListener('click', () => {
    sendCommand('ocs:request-save', {format: tabs.has(activeTab) ? null : 'dxf'});
  }, {signal});
  saveDXF.addEventListener('click', () => {
    if (saveDXF.hidden || busy()) return;
    try {
      workspace();
      const previous = tabs.get(activeTab);
      send('ocs:request-save', {format:previous && extension(previous.path) === '.dxf' ? null : 'dxf'});
    } catch (error) { report(error.message); }
  }, {signal});
  window.addEventListener('beforeunload', event => {
    if (!dirty && !busy()) return;
    event.preventDefault();
    event.returnValue = '';
  }, {signal});

  const ready = (async () => {
    context = await host.storage.workspaceFileContext();
    if (context.owner !== owner) throw Error('OpenCADStudio belongs to another Files workspace.');
    workspace();
    releaseWriter = context.registerFileWriter?.(async () => {
      if (dirty || busy()) throw Error('Finish saving the CAD drawing before transferring Files.');
      transferring = true;
      frame.inert = true;
      return () => { frame.inert = false; transferring = false; };
    });
    const connected = !context.files.temporary && owner === host.w.ownerSub &&
      typeof host.connectCraft === 'function' && typeof host.claimCraftReview === 'function';
    if (host.w.opencadstudioNewSettings != null && (!connected || !metric || host.w.launchContext))
      throw Error('Start a separate signed-in metric drawing.');
    const editor = new URL('./native/index.html?embed=1&workspace=1', import.meta.url);
    let modules;
    if (connected) {
      modules = await Promise.all([import('./workspace-editor.mjs'), import('./craft-chat.mjs')]);
      workspace();
      editor.searchParams.set('automation', '1');
    }
    frame.src = editor.href;
    await started.promise;
    workspace();
    report('Ready. For millimetres, enter INSUNITS and then 4.');
    if (modules) {
      const [{connectDrawing}, {bindCraftChat}] = modules;
      refreshBinding = await connectDrawing({
        host, context, element, frame, signal, workspace, save:saveReviewed, metric, bindCraftChat,
        snapshot:() => ({
          tab:activeTab, file:tabs.get(activeTab), dirty, saving, draft:command.value,
          pending:!!(picking || opening || writing || transferring || capture),
        }),
      });
      workspace();
      if (metric) report('New drawing in millimetres.');
    }
    const launch = host.w.launchContext;
    if (launch) {
      if (launch.storage !== 'account' || launch.owner !== owner) throw Error('Open the drawing from My files.');
      await open(workspacePath(launch.path), launch.restore ? undefined : launch.sha256,
        launch.restore ? undefined : launch.acceptedRevision);
    }
  })().finally(() => clearTimeout(timer));
  ready.catch(error => report(error.message));

  return {
    element,
    ready,
    focus: focusDrawing,
    async requestClose() {
      if (busy()) {
        report('Finish opening or saving the drawing before closing.');
        return false;
      }
      return !dirty || host.ui.confirm('Discard unsaved changes to the CAD drawings?', {confirmLabel: 'Discard', signal});
    },
    dispose() {
      abort.abort();
      releaseWriter?.();
      tabs.clear();
    },
  };
}
