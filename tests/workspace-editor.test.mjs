// SPDX-License-Identifier: GPL-3.0-or-later
// node --test tests/workspace-editor.test.mjs
// Set OCS_CRAFT_CHAT to the assembled sibling module for the full mount tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {connectDrawing} from '../web/workspace-editor.mjs';

const inspect = {name:'inspect_drawing', arguments:{}};
const execute = (command, params) => ({name:'execute', arguments:{command, ...(params ? {params} : {})}});
const rect = execute('rectang', {p1:[10,20], p2:[90,70]});
const circle = execute('circle', {center:[50,45], radius:10});
const fit = execute('zoom', {mode:'extents'});
const save = path => ({name:'save', arguments:path ? {path} : {}});
const result = value => JSON.parse(value.content[0].text);

// The public WASM exports are a two-step ticket API. Read queries have
// different envelopes from mutations. Zoom first returns "accepted".
function native() {
  const drawing = {rows:[], history:[], redo:[], units:6, requests:[], start:true};
  const state = {
    ok:true, session_id:'web-123', enabled:true, document_id:1, revision:0,
    geometry_revision:6, camera_revision:0, layout:'Model', documents:[],
  };
  function active() {
    state.documents = [{id:state.document_id, start:drawing.start, revision:state.revision, dirty:!!drawing.dirty}];
    return structuredClone(state);
  }
  let pending;
  function run(req) {
    drawing.requests.push(req);
    drawing.before?.(req);
    if (req.op === 'state') return active();
    if (req.op === 'operation') {
      assert.equal(req.request_id, pending.request_id);
      return pending;
    }
    assert.equal(req.active_only, true);
    for (const key of ['revision','geometry_revision','document_id','session_id']) {
      if (req.op === 'new' && key === 'geometry_revision') continue;
      if (req[key] !== state[key]) return {ok:false, code:'stale_state'};
    }
    if (req.op === 'header') return {ok:true, insertion_units:drawing.units};
    if (req.op === 'query') {
      const rows = drawing.rows;
      return {ok:true, document_id:state.document_id, geometry_revision:state.geometry_revision,
        count:rows.length, entities:rows.slice(0, req.limit)};
    }
    const result = {};
    if (req.op === 'new') {
      drawing.start = false;
      state.document_id++;
      state.geometry_revision = 11;
    } else if (req.op === 'run') {
      assert.equal(req.cmd, 'ZOOM EXTENTS');
      state.camera_revision++;
    } else {
      if (req.op === 'sysvar') {
        assert.deepEqual(req.set, {insunits:4});
        drawing.units = 4;
      } else if (req.op === 'entities_create') {
        const [row] = req.entities;
        assert.equal(req.entities.length, 1);
        drawing.history.push(drawing.rows);
        drawing.redo = [];
        drawing.rows = [...drawing.rows, row.type === 'LwPolyline'
          ? {type:'Polyline', vertices:row.vertices, properties:{is_closed:row.closed}}
          : {type:'Circle', center:[...row.center,0], radius:row.radius}];
        state.geometry_revision += 7;
        result.created = 1;
      } else {
        assert.ok(['undo', 'redo'].includes(req.op));
        const [from, to] = req.op === 'undo' ? [drawing.history, drawing.redo] : [drawing.redo, drawing.history];
        to.push(drawing.rows);
        drawing.rows = from.pop();
        state.geometry_revision += 2;
      }
      drawing.dirty = true;
      state.revision++;
    }
    drawing.changed?.();
    const reply = {ok:true, status:'completed', request_id:req.request_id, state:active(), result};
    if (req.op !== 'run') return reply;
    pending = reply;
    return {ok:true, request_id:req.request_id, status:'accepted'};
  }
  const tickets = new Map();
  const api = {
    ocs_control_submit(raw) {
      const id = crypto.randomUUID();
      tickets.set(id, JSON.stringify(run(JSON.parse(raw))));
      return id;
    },
    ocs_control_take(id) {
      const reply = tickets.get(id);
      tickets.delete(id);
      return reply;
    },
  };
  return Object.assign(drawing, {api, state});
}

async function fixture(options = {}) {
  const run = native();
  Object.assign(run, options);
  const frame = {contentWindow:Object.assign(new EventTarget(), {wasmBindings:run.api}), contentDocument:{}};
  const link = new AbortController(), call = new AbortController(), instance = new AbortController();
  const host = {w:{ownerSub:'account'}, signal:instance.signal};
  let editor, invocations;
  const refresh = await connectDrawing({
    host, context:{owner:'account', files:{}, valid:() => !run.invalid},
    element:new EventTarget(), frame, workspace() {}, signal:host.signal,
    snapshot:() => ({tab:String(run.state.document_id), pending:run.pending, draft:run.draft}),
    save() { throw Error('Unexpected save'); }, metric:true,
    bindCraftChat:options => {
      ({editor, invocations} = options);
      assert.deepEqual(editor.commands, []);
      return () => {};
    },
  });
  const check = () => { if (run.revoked) throw Error('Revoked'); };
  const writer = await editor.openWriter(link.signal, () => !run.detached, check);
  const token = () => {
    const candidate = Object.freeze({});
    invocations.set(candidate, {check, request:{command:'opencadstudio-mcp', documentId:'2', resourceId:'draft:2'}});
    return candidate;
  };
  return Object.assign(run, {
    frame, link, call, host, instance, refresh, token,
    apply:(input, candidate = token()) => writer.write('opencadstudio-mcp', input, candidate, check, call.signal),
  });
}

test('new Start screen becomes one measured drawing, typed geometry, view and owned history', async () => {
  const x = await fixture({before(req) {
    if (req.op === 'new') {
      this.state.geometry_revision += 2; // A redraw of the Start tab.
      assert.equal(Object.hasOwn(req, 'geometry_revision'), false);
    }
    if (req.op !== 'new' && req.op !== 'state' && req.op !== 'operation') {
      assert.equal(req.geometry_revision, this.state.geometry_revision);
    }
  }});
  assert.equal(x.requests.filter(q => q.op === 'new').length, 1);
  assert.deepEqual(result(await x.apply(inspect)), {entityCount:0, insertionUnits:4, units:'mm', entities:[]});
  const first = result(await x.apply(rect));
  assert.equal(first.entityCount, 1);
  assert.deepEqual(first.entities, [{type:'Polyline', closed:true, vertices:[[10,20],[90,20],[90,70],[10,70]]}]);
  const second = result(await x.apply(circle));
  assert.equal(second.entityCount, 2);
  assert.deepEqual(second.entities[1], {type:'Circle', center:[50,45,0], radius:10});
  assert.equal(result(await x.apply(fit)).entityCount, 2);
  assert.equal(result(await x.apply(execute('u'))).entityCount, 1);
  assert.equal(result(await x.apply(execute('u'))).entityCount, 0);
  assert.equal((await x.apply(execute('u'))).isError, true);
  assert.equal(result(await x.apply(execute('redo'))).entityCount, 1);
  assert.equal(result(await x.apply(execute('redo'))).entityCount, 2);
  assert.equal((await x.apply(execute('redo'))).isError, true);
});

test('an empty-scene redraw between reads does not replay creation or unit setting', async () => {
  let refreshed = false;
  const x = await fixture({before(req) {
    if (!refreshed && req.op === 'query') {
      this.state.geometry_revision++;
      refreshed = true;
    }
  }});
  assert.equal(x.units, 4);
  for (const op of ['new','sysvar']) assert.equal(x.requests.filter(q => q.op === op).length, 1);
  await assert.rejects(fixture({before(req) { if (req.op === 'query') this.state.revision++; }}));
});

test('never reset an existing drawing or take over a pending command at launch', async () => {
  await assert.rejects(fixture({start:false}));
  await assert.rejects(fixture({before(req) { if (req.op === 'state') this.state.command = {name:'LINE'}; }}));
});

test('short and long coordinates, unknown parameters, paths and generic commands have no dispatch', async () => {
  const x = await fixture(), count = x.requests.length;
  for (const input of [
    execute('rectang', {p1:[5,5], p2:[5,20]}), execute('rectang', {p1:[0], p2:[1,1]}),
    execute('circle', {center:[10,10,0], radius:1}), execute('circle', {center:[null,10], radius:1}),
    execute('circle', {center:[1,2], radius:Infinity}), execute('circle', {center:[1,2], radius:0}),
    execute('run', {cmd:'ZOOM EXTENTS'}), execute('zoom', {mode:'extents', path:'x'}),
    execute('u', {count:1}), {name:'inspect_drawing',arguments:{path:'x'}},
    ...['/a.dxf','a.dwg','a/../b.dxf','.app/a.dxf',' .dxf','a'.repeat(2045)+'.dxf'].map(save),
    save(),
  ]) assert.equal((await x.apply(input)).isError, true);
  assert.equal(x.requests.length, count);
});

test('only a fresh scoped grant can dispatch once', async () => {
  const x = await fixture(), token = x.token();
  await assert.rejects(x.apply(rect, {}));
  await x.apply(rect, token);
  await assert.rejects(x.apply(rect, token));
  assert.equal(x.rows.length, 1);
});

test('native changes require a fresh read and permanently retire earlier history', async () => {
  const x = await fixture();
  await x.apply(rect);
  x.state.revision++;
  x.state.geometry_revision++;
  assert.equal((await x.apply(circle)).status, 'document-changed');
  await x.apply(inspect);
  assert.equal((await x.apply(execute('u'))).isError, true);
  assert.equal(x.requests.some(q => q.op === 'undo'), false);
  assert.equal(result(await x.apply(circle)).entityCount, 2);
  x.units = 6;
  assert.equal(result(await x.apply(inspect)).units, 'm');
  assert.equal((await x.apply(circle)).isError, true);
});

for (const [kind, interrupt] of Object.entries({
  'wrong tab':x => x.state.document_id++, 'revoked':x => x.revoked = true,
  'owner change':x => x.host.w.ownerSub = 'other', 'pending command':x => x.state.command = {name:'LINE'},
  'modal':x => x.state.modal = 'Open', 'manual text':x => x.draft = 'L',
  'document replaced':x => x.frame.contentDocument = {},
  'session changed':x => x.state.session_id = 'new', 'detached':x => x.detached = true,
  'cancelled':x => x.call.abort(), 'closed':x => x.instance.abort(),
})) test(kind + ' blocks dispatch', async () => {
  const x = await fixture();
  interrupt(x);
  assert.equal((await x.apply(rect)).status, 'document-changed');
  assert.equal(x.rows.length, 0);
});

test('unknown native completion retires the writer without replay', async () => {
  const x = await fixture();
  x.before = req => { if (req.op === 'entities_create') x.state.revision++; };
  await assert.rejects(x.apply(rect));
  await assert.rejects(x.apply(rect));
  assert.equal(x.requests.filter(q => q.op === 'entities_create').length, 1);
});

// The viewer owns the real bridge. Test its one-use approvals, binding and
// save adoption inside a temporary assembly without vendoring another copy.
const chat = process.env.OCS_CRAFT_CHAT;
const integrated = (name, body) => test(name, {skip:chat ? false : 'Set OCS_CRAFT_CHAT'}, body);
async function mounted(t, {saved = false, guest = false} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ocs-workspace-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  for (const file of ['workspace.mjs','workspace-editor.mjs']) {
    await copyFile(new URL('../web/' + file, import.meta.url), join(dir, file));
  }
  await copyFile(chat, join(dir, 'craft-chat.mjs'));
  const {mount} = await import(pathToFileURL(join(dir, 'workspace.mjs')));
  const globals = ['window','document','location','ResizeObserver'];
  const previous = globals.map(k => Object.getOwnPropertyDescriptor(globalThis, k));
  t.after(() => globals.forEach((key, i) => {
    if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
    else delete globalThis[key];
  }));
  const run = native(), actions = [], owner = 'synthetic', account = {};
  const instance = new AbortController(), stop = new AbortController();
  const session = {signal:stop.signal, valid:() => !stop.signal.aborted};
  const source = {path:'Documents/Plan.dxf', sha256:'a'.repeat(64), acceptedRevision:crypto.randomUUID()+'.1'};
  const w = {id:3, workspace:1, app:'opencadstudio', ownerSub:owner, ...(saved
    ? {launchContext:{storage:'account', owner, ...source}} : guest ? {} : {opencadstudioNewSettings:'{"metric":true}'})};
  const frame = new EventTarget(), contentWindow = new EventTarget();
  const emit = (type, info) => window.dispatchEvent(Object.assign(new Event('message'), {
    origin:location.origin, source:contentWindow, data:{source:'opencadstudio-embed', type, ...info},
  }));
  const tab = () => String(run.state.document_id);
  const emitState = (extra = {}) => emit('ocs:state', {
    tabId:run.start ? null : tab(), saving:!!run.saving, dirty:!!run.dirty, ...extra,
  });
  run.changed = emitState;
  const uploaded = new Uint8Array([48,10,69,79,70,10]);
  const stored = new Map(saved ? [[source.path, source]] : []);
  Object.assign(contentWindow, {
    wasmBindings:run.api,
    postMessage(msg) {
      actions.push(msg);
      if (msg.type === 'ocs:open') {
        run.start = false;
        run.units = 4;
        run.state.document_id++;
        emit('ocs:loaded', {tabId:tab(), requestId:msg.requestId, name:msg.name});
        emitState();
      } else if (msg.type === 'ocs:request-save') {
        run.saving = true;
        emitState();
        queueMicrotask(() => {
          run.duringCapture?.();
          emit('ocs:save', {tabId:tab(), format:'dxf', buffer:uploaded.slice().buffer,
            saveId:'save-1', saveAs:true, ...run.packet});
        });
      } else if (msg.type === 'ocs:saved') {
        run.saving = false;
        if (msg.ok && !run.stayDirty) run.dirty = false;
        emitState();
      }
    },
  });
  const child = {body:{}, querySelector:selector => selector === 'canvas' ? canvas : null};
  child.activeElement = child.body;
  const canvas = {closest:() => null, focus(options) {
    run.focused = true;
    run.focusOptions = options;
    document.activeElement = frame;
    child.activeElement = canvas;
  }};
  // In Chromium, focusing the outer iframe again blurs the active canvas.
  Object.assign(frame, {isConnected:true, closest:() => null, contentWindow, contentDocument:child, focus() {
    run.focused = true;
    document.activeElement = frame;
    child.activeElement = child.body;
  }});
  const buttons = [];
  Object.defineProperty(frame, 'src', {set(value) {
    run.url = value;
    queueMicrotask(() => { emit('ocs:ready'); emitState(); });
  }});
  globalThis.window = new EventTarget();
  globalThis.location = {origin:'https://synthetic.invalid'};
  globalThis.document = {body:{}, hasFocus:() => true, querySelector:() => null, createElement(tag) {
    if (tag === 'iframe') return frame;
    const node = Object.assign(new EventTarget(), {tag, value:'', append() {}, setAttribute() {}});
    if (tag === 'button') buttons.push(node);
    return node;
  }};
  globalThis.ResizeObserver = class {observe() {} disconnect() {}};
  const files = {
    temporary:guest,
    async read(path) { return {...stored.get(path), data:uploaded}; },
    async version(path) { return {...stored.get(path), ...run.override}; },
    async write(path, data, expected, {signal, previousRevision}) {
      actions.push({type:'write', path, expected, previousRevision});
      assert.equal(expected, stored.get(path)?.sha256 ?? null);
      assert.equal(previousRevision, stored.get(path)?.acceptedRevision ?? null);
      run.inWrite?.();
      signal.throwIfAborted();
      if (run.failed) throw Error('Private error must not escape.');
      const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', data)).toString('hex');
      const pin = previousRevision ? previousRevision.split('.')[0]+'.2' : crypto.randomUUID()+'.1';
      const row = {path, sha256, acceptedRevision:pin};
      stored.set(path, row);
      run.afterWrite?.();
      return row;
    },
  };
  let bridge, permit, savedCount = 0;
  document.activeElement = document.body;
  const host = {
    w, signal:instance.signal, session:() => account,
    storage:{workspaceOwner:() => owner, workspaceFileContext:async () => ({files, owner, valid:() => true})},
    desktop:{active:w.id, current:w.workspace, updateAccountFileBinding(_, row) {
      if (row.path) w.launchContext = {storage:'account', ...row};
      else delete w.launchContext;
    }},
    commands:{bindDocument:() => () => {}, documentToken:() => 'document'},
    connectCraft:b => { bridge = b; return () => {}; },
    claimCraftReview(signal, id, args) {
      if (!permit || permit.signal !== signal || id !== 'opencadstudio-mcp' || args !== permit.args) return;
      permit = null;
      return {writer:session, check() { signal.throwIfAborted(); }, finish() {}, saved() { savedCount++; }};
    },
  };
  const app = mount(host);
  t.after(() => { stop.abort(); instance.abort(); app.dispose(); });
  await app.ready;
  if (guest) return Object.assign(run, {bridge});
  const operation = new AbortController();
  await bridge.openWriter(await bridge.capture(), session, operation.signal);
  async function apply(args) {
    permit = {args, signal:operation.signal};
    return bridge.mcp(args, operation.signal);
  }
  return Object.assign(run, {w, bridge, source, stored, apply, actions, emitState, operation,
    frame, child, canvas, buttons, host,
    focus:app.focus, desktop:host.desktop, savedCount:() => savedCount,
    async manualSave() {
      const prior = w.launchContext;
      emit('ocs:save', {tabId:tab(), format:'dxf', buffer:uploaded.slice().buffer,
        saveId:'save-1', saveAs:false});
      await new Promise(resolve => setImmediate(resolve));
      for (let i = 0; w.launchContext === prior && i < 50; i++)
        await new Promise(resolve => setTimeout(resolve, 2));
      assert.notEqual(w.launchContext, prior);
    },
  });
}

integrated('temporary workspace does not opt into automation', async t => {
  const x = await mounted(t, {guest:true});
  assert.equal(new URL(x.url).searchParams.has('automation'), false);
  assert.equal(x.bridge, undefined);
});

for (const mode of ['create', 'replace', 'save as']) integrated(mode + ' verifies native and Files receipts', async t => {
  const x = await mounted(t, {saved:mode !== 'create'});
  const dest = mode === 'replace' ? x.source.path : 'Documents/Measured.dxf';
  assert.equal((await x.apply(rect)).isError, false);
  const receipt = await x.apply(save(mode === 'replace' ? undefined : dest));
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.savedPath, dest);
  assert.deepEqual(result(receipt), {path:dest});
  assert.equal(x.w.launchContext.acceptedRevision, x.stored.get(dest).acceptedRevision);
  assert.equal(x.savedCount(), 1);
  assert.equal(x.actions.filter(a => a.type === 'write').length, 1);
  assert.equal(x.actions.filter(a => a.type === 'ocs:saved' && a.ok).length, 1);
  assert.equal(x.focused, undefined);
  if (mode === 'save as') assert.deepEqual(x.stored.get(x.source.path), x.source);
  await assert.rejects(x.apply(save()));
});

for (const [kind, inject] of Object.entries({
  'wrong native format':x => x.packet = {format:'dwg'},
  'changed native revision':x => x.duringCapture = () => x.state.revision++,
  'changed Files version':x => x.duringCapture = () => x.override = {acceptedRevision:crypto.randomUUID()+'.2'},
  'cancel during commit':x => x.inWrite = () => x.operation.abort(),
  'cancel after commit':x => x.afterWrite = () => x.operation.abort(),
  'unverified receipt':x => x.afterWrite = () => x.override = {sha256:'f'.repeat(64)},
  'unclean native receipt':x => x.stayDirty = true,
  'storage error':x => x.failed = true,
})) integrated(kind + ' cannot acknowledge an agent save', async t => {
  const x = await mounted(t, {saved:true});
  await x.apply(circle);
  inject(x);
  const response = await x.apply(save('Documents/Measured.dxf')).catch(error => ({error:error.message}));
  assert.notEqual(response.status, 'saved');
  assert.doesNotMatch(JSON.stringify(response), /Private error/);
  assert.equal(x.savedCount(), 0);
  assert.equal(x.w.launchContext.path, x.source.path);
  assert.ok(x.actions.filter(a => a.type === 'write').length <= 1);
  if (kind !== 'unclean native receipt') assert.equal(x.actions.at(-1).ok, false);
});

integrated('switching A to B to A cannot recover an earlier writer', async t => {
  const x = await mounted(t);
  x.emitState({tabId:'3'});
  x.emitState();
  await assert.rejects(x.apply(rect));
  assert.equal(x.rows.length, 0);
});

integrated('a manual in-place save requires inspection and retires previous history', async t => {
  const x = await mounted(t, {saved:true});
  await x.apply(rect);
  await x.manualSave();
  assert.equal(x.focused, true);
  assert.equal((await x.apply(circle)).status, 'document-changed');
  assert.equal(result(await x.apply(inspect)).entityCount, 1);
  assert.equal((await x.apply(execute('u'))).isError, true);
  assert.equal(result(await x.apply(circle)).entityCount, 2);
});

for (const [reason, change] of Object.entries({
  'workspace switch':x => x.desktop.current++,
  'window change':x => x.desktop.active++,
  'different keyboard owner':() => document.activeElement = {},
  'open dialog':() => document.querySelector = () => ({}),
})) integrated('manual save leaves focus alone after ' + reason, async t => {
  const x = await mounted(t, {saved:true});
  x.inWrite = () => change(x);
  await x.manualSave();
  assert.equal(x.focused, undefined);
  x.focus();
  assert.equal(x.focused, undefined);
});

integrated('Ctrl+S preserves child canvas focus without focusing either element again', async t => {
  const x = await mounted(t, {saved:true});
  document.activeElement = x.frame;
  x.child.activeElement = x.canvas;
  await x.manualSave();
  assert.equal(x.child.activeElement, x.canvas);
  assert.equal(x.focused, undefined);
});

integrated('Save DXF returns focus to the editor canvas instead of the iframe body', async t => {
  const x = await mounted(t, {saved:true});
  document.activeElement = x.buttons.find(button => button.textContent === 'Save DXF');
  assert.ok(document.activeElement);
  await x.manualSave();
  assert.equal(document.activeElement, x.frame);
  assert.equal(x.child.activeElement, x.canvas);
  assert.deepEqual(x.focusOptions, {preventScroll:true});
});

for (const [reason, change] of Object.entries({
  'child text field':x => { document.activeElement = x.frame; x.child.activeElement = {}; },
  'child dialog':x => x.child.querySelector = selector => selector === 'canvas' ? x.canvas : {},
  'inert canvas':x => x.canvas.closest = () => ({}),
  'missing canvas':x => x.child.querySelector = () => null,
  'background desktop':() => document.hasFocus = () => false,
  'minimized window':x => x.w.minimized = true,
  'changed owner':x => x.w.ownerSub = 'another-account',
})) integrated('a pending manual save cannot take focus after ' + reason, async t => {
  const x = await mounted(t, {saved:true});
  x.inWrite = () => change(x);
  await x.manualSave();
  assert.equal(x.focused, undefined);
});
