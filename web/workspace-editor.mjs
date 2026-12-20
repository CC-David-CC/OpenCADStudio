// SPDX-License-Identifier: GPL-3.0-or-later
// This module uses the existing in-frame WASM API. No request supplied by
// the caller is forwarded to that API, or accepted via window messages.
const requireState = ok => {
  if (!ok) throw new DOMException('Check the active drawing.', 'AbortError');
};
const delay = () => new Promise(resolve => setTimeout(resolve, 16));
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (v, ...keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
const integer = n => Number.isSafeInteger(n) && n >= 0;
const coordinate = n => Number.isFinite(n) && Math.abs(n) <= 1e9;
const point = p => Array.isArray(p) && p.length === 2 && coordinate(p[0]) && coordinate(p[1]);
const text = (data, isError = false) => ({
  isError, content: [{type:'text', text:isError ? data : JSON.stringify(data)}],
});
const changed = () => ({applied:false, status:'document-changed'});
const pin = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9]\d{0,18}$/.test(v);
const dxf = path => typeof path === 'string' && path.isWellFormed() && path.length <= 2048 &&
  /\.dxf$/i.test(path) && !/[\x00-\x1f\x7f-\x9f\\:]/.test(path) &&
  path.split('/').every(part => part && part === part.trim() && !['.', '..', '.app'].includes(part)) &&
  path.split('/').at(-1).length > 4;

function plan(input, current) {
  if (!only(input, 'name', 'arguments')) return null;
  const {name, arguments:args} = input;
  if (name === 'inspect_drawing' && only(args)) return {inspect:true};
  if (name === 'save' && only(args, 'path')) {
    const path = Object.hasOwn(args, 'path') ? args.path : current;
    return dxf(path) ? {path} : null;
  }
  if (name !== 'execute' || !only(args, 'command', 'params')) return null;
  const {command, params:p = {}} = args;
  if ((command === 'u' || command === 'redo') && only(p)) {
    return {op:command === 'u' ? 'undo' : 'redo'};
  }
  if (command === 'zoom' && only(p, 'mode') && p.mode === 'extents') {
    return {op:'run', cmd:'ZOOM EXTENTS'};
  }
  if (command === 'circle' && only(p, 'center', 'radius') &&
      point(p.center) && coordinate(p.radius) && p.radius > 0) {
    return {op:'entities_create', entities:[{type:'Circle', center:p.center, radius:p.radius}]};
  }
  if (command === 'rectang' && only(p, 'p1', 'p2') && point(p.p1) && point(p.p2)) {
    const [[x, y], [a, b]] = [p.p1, p.p2];
    if (x !== a && y !== b) {
      return {op:'entities_create', entities:[{
        type:'LwPolyline', vertices:[[x,y], [a,y], [a,b], [x,b]], closed:true,
      }]};
    }
  }
  return null;
}

function geometry(row) {
  // Keep arbitrary drawing text, layer names, handles and file metadata local.
  if (row.type === 'Circle' && row.center?.length === 3 && row.center.every(Number.isFinite) &&
      Number.isFinite(row.radius)) {
    return {type:'Circle', center:row.center, radius:row.radius};
  }
  if (row.type === 'Polyline' && Array.isArray(row.vertices) && row.vertices.length <= 16 &&
      row.vertices.every(point)) {
    return {type:'Polyline', vertices:row.vertices,
      ...(typeof row.properties?.is_closed === 'boolean' ? {closed:row.properties.is_closed} : {})};
  }
  return {type:'Other'};
}

function idle(s) {
  requireState(s.ok && s.enabled === true && !s.read_only && !s.operation && !s.command &&
    !s.block_editor && !s.modal && !s.text_editor && !s.mtext_editor && s.layout === 'Model' &&
    integer(s.document_id) && integer(s.revision) && integer(s.geometry_revision) &&
    integer(s.camera_revision) && typeof s.session_id === 'string' && s.session_id);
  const doc = s.documents.find(d => d.id === s.document_id);
  requireState(doc && doc.revision === s.revision && typeof doc.dirty === 'boolean');
  return doc;
}

const target = state => ({
  session_id:state.session_id, document_id:state.document_id, active_only:true,
  revision:state.revision, geometry_revision:state.geometry_revision,
});

async function request(api, body, check, admit) {
  const deadline = performance.now() + 15000;
  function guard() {
    check();
    requireState(performance.now() < deadline);
  }
  async function exchange(payload, submit) {
    guard();
    submit?.();
    const ticket = api.ocs_control_submit(JSON.stringify({protocol:1, ...payload}));
    for (;;) {
      guard();
      const response = api.ocs_control_take(ticket);
      if (response) return JSON.parse(response);
      await delay();
    }
  }
  const id = crypto.randomUUID();
  let reply = await exchange({...body, request_id:id}, admit);
  while (reply.ok && ['accepted','running'].includes(reply.status)) {
    requireState(reply.request_id === id);
    await delay();
    reply = await exchange({op:'operation', request_id:id});
  }
  guard();
  if (!admit && reply.code === 'stale_state') throw new StaleRead();
  requireState(reply.ok === true);
  if (admit) requireState(reply.status === 'completed' && reply.request_id === id);
  return reply;
}

class StaleRead extends Error {}

async function measure(api, state, check) {
  const expected = target(state);
  const header = await request(api, {...expected, op:'header'}, check);
  const result = await request(api, {...expected, op:'query', detail:'full', limit:8}, check);
  requireState(result.document_id === state.document_id && result.geometry_revision === state.geometry_revision &&
    integer(result.count) && result.entities.length === Math.min(8, result.count) &&
    integer(header.insertion_units));
  const code = header.insertion_units;
  return {
    entityCount:result.count, units:({0:'unitless',1:'in',2:'ft',4:'mm',5:'cm',6:'m'})[code] || 'other',
    insertionUnits:code, entities:result.entities.map(geometry),
  };
}

// A metric launch owns the untouched Start screen only. Never change the
// units of an existing drawing, including one opened while startup stalled.
async function newMetric(api, check) {
  let state = await request(api, {op:'state'}, check);
  requireState(idle(state).start === true && state.documents.length === 1);
  // The Start screen can still redraw its empty preview as fonts arrive.
  // It is not a drawing. Pin the untouched Start tab and its edit revision
  // here. Every request on an actual drawing also pins geometry_revision.
  const begin = await request(api, {
    op:'new', active_only:true, session_id:state.session_id,
    document_id:state.document_id, revision:state.revision,
  }, check, check);
  requireState(idle(begin.state).start === false && begin.state.document_id !== state.document_id &&
    begin.state.session_id === state.session_id && begin.state.revision === 0);
  // New empty scenes redraw too. Only repeat reads if that preview changes.
  // A different tab, edit revision or user interaction stops startup.
  async function settled(expected) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const seen = await request(api, {op:'state'}, check);
      requireState(idle(seen).start === false && seen.session_id === expected.session_id &&
        seen.document_id === expected.document_id && seen.revision === expected.revision);
      try {
        const result = await measure(api, seen, check);
        requireState(result.entityCount === 0);
        return {state:seen, units:result.insertionUnits};
      } catch (error) {
        if (!(error instanceof StaleRead)) throw error;
      }
    }
    throw Error('Wait for the new drawing to finish loading.');
  }
  let drawing = await settled(begin.state);
  state = drawing.state;
  if (drawing.units !== 4) {
    const update = await request(api, {...target(state), op:'sysvar', set:{insunits:4}}, check, check);
    idle(update.state);
    requireState(update.state.document_id === state.document_id && update.state.session_id === state.session_id);
    drawing = await settled(update.state);
  }
  requireState(drawing.units === 4);
  return drawing.state;
}

export async function connectDrawing({
  host, context, element, frame, signal, workspace, snapshot, save, bindCraftChat, metric,
}) {
  const win = frame.contentWindow, document = frame.contentDocument, api = win.wasmBindings;
  const input = new EventTarget(), invocations = new WeakMap(), listeners = new Set();
  const lifetime = AbortSignal.any([signal, host.signal]);
  let generation = 0, typed = 0, nativeDraft = false, writer, dispose, session;
  function valid() {
    return !lifetime.aborted && host.w.ownerSub === context.owner && context.valid() &&
      !context.files.temporary && frame.contentWindow === win && frame.contentDocument === document &&
      win.wasmBindings === api && !frame.inert;
  }
  function ensure() {
    requireState(valid());
    workspace();
  }

  for (const node of [win, element]) {
    for (const type of ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'paste', 'cut', 'drop', 'wheel']) {
      node.addEventListener(type, event => {
        if (!event.isTrusted) return;
        if (node === win && type === 'keydown') {
          if (event.key === 'Escape' || event.key === 'Enter') nativeDraft = false;
          else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) nativeDraft = true;
        }
        generation++;
        if (type !== 'pointerdown' && type !== 'wheel') typed++;
        input.dispatchEvent(new Event('change'));
      }, {capture:true, passive:true, signal:lifetime});
    }
  }

  const fileBinding = {
    snapshot() {
      const {tab, file} = snapshot();
      return {
        loaded:!!tab && (!file || dxf(file.path) && pin(file.acceptedRevision)),
        documentId:tab, path:file?.path ?? null,
        revision:file?.sha256 ?? null, acceptedRevision:file?.acceptedRevision,
      };
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  function settled() {
    const {pending, draft, saving} = snapshot();
    return !pending && !saving && !draft && !nativeDraft;
  }
  function bind() {
    const lifecycle = {snapshot:() => ({revision:generation, pending:!settled(), dirty:snapshot().dirty})};
    return bindCraftChat({
      editor:{commands:[], generation:() => generation, capture:() => capture(ensure), openWriter},
      view:{fileBinding, lifecycle}, host, context, valid, invocations, input,
    });
  }

  async function capture(check, saving = false) {
    const before = snapshot(), start = generation;
    const guard = () => {
      check();
      ensure();
      requireState(start === generation && (saving || settled()));
    };
    const state = await request(api, {op:'state'}, guard);
    const active = idle(state);
    const file = fileBinding.snapshot(), now = snapshot();
    requireState(!active.start && file.loaded && before.file === now.file && before.tab === now.tab &&
      String(state.document_id) === file.documentId && (!session || state.session_id === session));
    session = state.session_id;
    const launch = host.w.launchContext;
    if (file.path) requireState(launch?.storage === 'account' && launch.owner === context.owner &&
      launch.path === file.path && launch.sha256 === file.revision && launch.acceptedRevision === file.acceptedRevision);
    else requireState(!launch);
    return {
      state, file:now.file, documentId:file.documentId, resourceId:file.path || 'draft:' + file.documentId,
      stamp:JSON.stringify([state.session_id, state.document_id, state.revision, state.geometry_revision,
        active.dirty, typed]), dirty:active.dirty,
    };
  }

  async function openWriter(link, attached, firstCheck) {
    requireState(!writer || writer.aborted);
    const bound = snapshot().tab;
    let undo = 0, redo = 0, retired = false;
    function live() {
      ensure();
      requireState(!retired && !link.aborted && attached() && snapshot().tab === bound);
    }
    let current = await capture(() => { firstCheck(); live(); });
    writer = link;
    async function write(id, args, candidate, check, operation) {
      const proof = invocations.get(candidate);
      invocations.delete(candidate);
      requireState(!retired && proof?.check === check && writer === link && id === 'opencadstudio-mcp' &&
        proof.request.command === id && proof.request.documentId === bound &&
        proof.request.resourceId === current.resourceId);
      const action = plan(structuredClone(args), current.file?.path);
      if (!action) return text('Check the command, dimensions or My files DXF path.', true);

      const start = generation, inputAbort = new AbortController();
      const cancel = AbortSignal.any([lifetime, link, operation, inputAbort.signal]);
      const interrupt = () => inputAbort.abort();
      input.addEventListener('change', interrupt);
      let admitted = false;
      const admit = () => { admitted = true; };
      function guard() {
        check();
        live();
        requireState(start === generation && !cancel.aborted);
      }
      try {
        const before = await capture(guard);
        // The host can follow a human Save on the same storage object.
        // It must never follow Save As, a replacement, or an older version.
        const refreshed = before.file !== current.file;
        if (refreshed) {
          requireState(before.file && current.file && before.file.path === current.file.path);
          const [uuid, ordinal] = before.file.acceptedRevision.split('.');
          const [old, previous] = current.file.acceptedRevision.split('.');
          requireState(uuid === old && (BigInt(ordinal) > BigInt(previous) ||
            ordinal === previous && before.file.sha256 === current.file.sha256));
        }
        // OCS owns a shared history. Only consecutive, confirmed writer steps
        // may be reversed. A new inspection never restores old undo rights.
        if (refreshed || before.stamp !== current.stamp) {
          undo = redo = 0;
          if (!action.inspect) return changed();
        }
        if (action.op === 'undo' && !undo || action.op === 'redo' && !redo) {
          return text('Only uninterrupted edits by this connection can be undone or redone here.', true);
        }
        let state = before.state;
        const drawing = await measure(api, state, guard);
        if (!action.inspect && action.op !== 'run' && drawing.insertionUnits !== 4) {
          return text('This drawing is not in millimetres. Check INSUNITS in OpenCADStudio.', true);
        }
        if (action.path) {
          const verify = async (saved = false) => {
            const fresh = await capture(guard, true);
            requireState(fresh.file === before.file && fresh.state.revision === state.revision &&
              fresh.state.geometry_revision === state.geometry_revision &&
              fresh.state.camera_revision === state.camera_revision &&
              (saved ? !fresh.dirty : fresh.dirty === before.dirty));
            guard();
          };
          await save(action.path, before.file, bound, cancel, guard, verify, admit);
          guard();
          retired = true;
          return {...text({path:action.path}), status:'saved', savedPath:action.path};
        }
        if (action.op) {
          const reply = await request(api, {...target(state), ...action}, guard, admit);
          const next = reply.state;
          idle(next);
          requireState(next.document_id === state.document_id && next.session_id === state.session_id &&
            next.revision === state.revision + (action.op === 'run' ? 0 : 1) &&
            (action.op !== 'entities_create' || reply.result?.created === 1));
          state = next;
        }
        const result = action.inspect ? drawing : await measure(api, state, guard);
        const after = await capture(guard);
        guard();
        requireState(after.file === before.file && after.state.revision === state.revision &&
          after.state.geometry_revision === state.geometry_revision);
        if (action.op === 'entities_create') { undo++; redo = 0; }
        if (action.op === 'undo') { undo--; redo++; }
        if (action.op === 'redo') { redo--; undo++; }
        current = after;
        return text(result);
      } catch {
        undo = redo = 0;
        if (admitted) {
          retired = true;
          throw Error('Check the drawing and Files before continuing.');
        }
        return changed();
      } finally {
        input.removeEventListener('change', interrupt);
      }
    }
    return Object.freeze({write});
  }

  ensure();
  if (metric) {
    const state = await newMetric(api, () => { ensure(); requireState(generation === 0); });
    session = state.session_id;
    requireState(String(state.document_id) === snapshot().tab);
  }
  dispose = bind();
  lifetime.addEventListener('abort', dispose, {once:true});
  return () => { for (const fn of listeners) fn(); };
}
