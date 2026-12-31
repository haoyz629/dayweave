const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const pause = ms => new Promise(r => setTimeout(r, ms));
const dir = path.resolve('Temp/cache/dayweave-interactions');
const mode = process.argv[2] || 'core';
assert.ok(['core', 'calendar', 'trash', 'consistency', 'subtasks', 'updates', 'navigation', 'overdue', 'backup'].includes(mode), `Unknown suite: ${mode}`);
fs.mkdirSync(dir, {recursive:true});
const profile = fs.mkdtempSync(path.join(dir, `profile-${mode}-`));
const browserCandidates =
  process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ]
    : [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
        .filter(Boolean)
        .flatMap(root => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
          .map(exe => path.join(root, exe)));
const browser = process.env.DAYWEAVE_TEST_CHROME || browserCandidates.find(exe => fs.existsSync(exe));
assert.ok(browser && fs.existsSync(browser), 'Install Chrome/Edge or set DAYWEAVE_TEST_CHROME to its executable.');
const {pathToFileURL} = require('node:url');
function fixture(mode) {
  const ls = [];
  const calls = [];
  let fixedNow = Date.parse('2026-10-01T01:00:00Z');
  window.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
  };
  const day = '2026-10-01';
  const task = {id:'audit-task',title:'Audit initial',note:'',mode:'timeline',tagId:'',priority:'',done:false,date:day,startMin:607,duration:61,dateStart:day,dateEnd:day,subtasks:[],deletedAt:null,createdAt:day,updatedAt:day};
  const state = {snap:{tasks:[task],drafts:[],recurringRules:[],archivedRecurringRules:[],trash:[],tags:[],settings:{'ui.show_lunar':'true','ui.auto_draft':'true'}}, fail:new Set(), defer:new Set(), pending:[], calls, ls, occurrences:[]};
  if (mode === 'overdue') {
    state.snap.settings['ui.theme_mode'] = 'system';
    const yesterday = '2026-09-30', older = '2026-09-28';
    const doneChild = {id:'checked',text:'原完成记录',done:true,completedAt:'2026-09-29T11:00:00+08:00',schedule:null};
    const sample = (id,title,date,patch={}) => ({...task,id,title,date,dateStart:date,dateEnd:date,duration:30,...patch});
    state.snap.tasks = [
      sample('today-busy','今日安排',day,{startMin:540,duration:30}),
      sample('timed','定时任务：保留原标题备注标签和子任务进度'.repeat(3),yesterday,{startMin:540,note:'原备注',tagId:'work',priority:'P1',subtasks:[doneChild]}),
      sample('timed-older','较早定时任务',older,{startMin:600}),
      sample('all-day','昨日全天',yesterday,{mode:'flex'}),
      sample('multi','多日备份',older,{mode:'flex',dateEnd:'2026-09-29',subtasks:[doneChild,{id:'planned',text:'原子任务安排',done:false,schedule:{date:older,startMin:540,duration:30}}]}),
      sample('child-today','已排子任务的今日父任务',day,{mode:'flex',subtasks:[{id:'today-child',text:'今日子任务',done:false,schedule:{date:day,startMin:600,duration:15}}]}),
      sample('past-done','之前已完成',yesterday,{done:true}),
      sample('not-overdue','仍在进行的多日任务',older,{mode:'flex',dateEnd:day}),
      sample('pool','未安排',older,{mode:'pool'}),
    ];
    if (location.search === '?protected') state.snap.tasks.push(sample('protected','带独立排期的昨日任务',yesterday,{mode:'flex',subtasks:[{id:'keep',text:'保留',done:false,schedule:{date:yesterday,startMin:630,duration:30}}]}));
    if (location.search === '?packed') state.snap.tasks[0].duration = 900;
    if (location.search === '?many') for (let i=0;i<24;i++) state.snap.tasks.push(sample(`more-${i}`,`更早的全天任务 ${i}`,older,{mode:'flex'}));
    state.initial = structuredClone(state.snap.tasks);
    state.snap.tags = [{id:'work',name:'工作',color:'blue'}];
    state.events = new Map();
    state.occurrences = [{...task,id:'busy-occ',ruleId:'busy',occurrenceDate:day,mode:'timeline',title:'今日重复占位',startMin:570,duration:30,skipped:false,done:false},
      {...task,id:'past-repeat',ruleId:'old',occurrenceDate:yesterday,title:'历史重复不算逾期',skipped:false,done:false}];
  }
  window.audit = state;
  if (mode === 'updates') {
    state.updateInfo = {version:'0.2.11',enabled:location.search !== '?updates-disabled'};
    state.availableVersion = location.search === '?manual-current' ? null : '0.2.12';
    if (location.search === '?auto-failure') state.fail.add('download_app_update');
    Object.assign(state.snap.settings, {'ui.app_update.source':'gitee'}, JSON.parse(sessionStorage.getItem('update-preferences') ?? '{}'));
    const setTimeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => setTimeout(fn, delay === 4000 ? 25 : delay, ...args);
  }
  if (mode === 'subtasks' && ['?all-day', '?flex-locate'].includes(location.search)) task.mode = 'flex';
  if (mode === 'calendar') {
    const setInterval = window.setInterval.bind(window);
    window.setInterval = (fn, delay, ...args) => {
      if (delay === 30_000) state.tickClock = iso => { fixedNow = Date.parse(iso); fn(); };
      return setInterval(fn, delay, ...args);
    };
    if (location.search === '?recurring-only') {
      state.snap.tasks = [];
      state.occurrences = [{...task,id:'early-occ',ruleId:'daily',occurrenceDate:day,title:'Early occurrence',startMin:450,skipped:false}];
      state.defer.add('list_recurring_occurrences_range');
    } else if (location.search === '?empty-day') {
      state.snap.tasks = [];
    } else if (location.search === '?snap-30') {
      state.snap.settings['ui.snap_step'] = '30';
    }
  }
  if (mode === 'subtasks') {
    state.setClock = iso => { fixedNow = Date.parse(iso); };
    task.subtasks = JSON.parse(sessionStorage.getItem('test-subtasks')) ?? ['A','B','C'].map(id => ({id, text:id, done:id === 'B', completedAt:null, schedule:null}));
    if (task.mode === 'flex') task.subtasks.find(s => s.id === 'C').text = 'VeryLongSubtaskName'.repeat(12);
    if (location.search === '?long-subtasks') task.subtasks.push(...Array.from({length: 14}, (_,i) => ({id:`extra-${i}`, text:`Extra ${i}`, done:false})));
    if (location.search === '?flex-locate') {
      task.dateEnd = '2026-10-03';
      task.subtasks = task.subtasks.filter(s => ['A', 'B', 'C'].includes(s.id));
      task.subtasks.find(s => s.id === 'B').done = true;
      const sibling = i => ({...task, id:`flex-${i}`, title:`Flex ${i}`, subtasks:[]});
      state.snap.tasks = [...Array.from({length:5}, (_, i) => sibling(i)), task, sibling(5), sibling(6)];
    }
    const scenario = new URLSearchParams(location.search);
    if (scenario.has('schedule')) {
      task.mode = 'flex'; task.dateEnd = '2026-10-03';
      task.title = '季度复盘与改进'.repeat(14);
      task.subtasks = JSON.parse(sessionStorage.getItem('schedule-subtasks')) ?? [
        {id:'A',text:'整理销售数据'.repeat(16),done:false,completedAt:null,schedule:null},
        {id:'B',text:'历史完成项',done:true,completedAt:null,schedule:null},
      ];
      state.snap.settings['ui.theme_mode'] = scenario.get('schedule');
    }
    if (scenario.has('postpone')) {
      task.subtasks = [];
      const flex = (id, title, extra = {}) => ({...task,id,title,mode:'flex',subtasks:[],...extra});
      const child = (id, text, startMin, done = false) => ({id,text,done,completedAt:null,schedule:{date:day,startMin,duration:30}});
      state.snap.tasks = [
        task,
        {...task,id:'pool',title:'Pool task',mode:'pool',subtasks:[]},
        flex('all-day', 'All-day task'),
        flex('done-day', 'Completed task', {done:true}),
        flex('parent', 'Multi-day parent', {dateEnd:'2026-10-02', subtasks:[child('move','Scheduled child',720), child('keep','Completed child',780,true)]}),
        flex('single-parent', 'Single-day parent', {subtasks:[child('locked','Single-day child',840)]}),
      ];
      state.snap.settings['ui.theme_mode'] = scenario.get('postpone');
    }
  }
  if (mode === 'trash') {
    state.snap.trash=[{...task,id:'trash-a',deletedAt:day},{...task,id:'trash-b',deletedAt:day}];
    state.snap.trashedNotes=[{id:'note-trash',title:'Saved note',content:'Body',groupId:'',tagId:'',pinned:false,linkedDate:day,createdAt:day,updatedAt:day,deletedAt:day}];
  }
  if (mode === 'consistency') {
    state.floating = {visible:true, shortcut:'Alt+Shift+Space'};
    if (new URLSearchParams(location.search).has('capsule')) {
      Object.assign(state.floating, {view:'capsule', lastExpandedView:'today', layer:'top', edgeSnap:true, dockedEdge:'left', dockCollapsed:false, locked:true, opacity:92});
    }
    state.events = new Map();
    state.emit = (event,payload) => {
      for (const [id,name] of state.events) if (event === name) ls[id-1]({event,id,payload});
    };
    state.snap.tags = [{id:'work',name:'work',color:'blue'}, {id:'shop',name:'workshop',color:'rose'}];
    state.snap.drafts = [{...task,id:'tagged-draft',title:'Tagged draft',mode:'pool',tagId:'work'}];
    state.snap.tasks.push(...['Timeline drop','Mini calendar drop','Month drop'].map(title=>({...task,id:title,title,mode:'pool',startMin:0,duration:45})));
    const rule = {id:'national',title:'节后工作日',note:'',tagId:'',priority:'',frequency:'weekdays',weekdays:[],monthDay:null,mode:'timeline',startMin:570,duration:30,startsOn:day,endsOn:null,active:true,createdAt:day,updatedAt:day};
    state.snap.recurringRules = [rule, {...rule,id:'makeup',title:'周末补班',startsOn:'2026-10-10'}];
    state.occurrences = ['2026-11-20','2026-12-20','2027-01-20'].map((date,i) => ({...rule,id:date,ruleId:rule.id,occurrenceDate:date,title:`Range ${i+1}`,done:false,skipped:false}));
    if (location.search === '?note-preview') {
      Object.assign(state.snap.settings, {'ui.theme_mode':'system', 'ui.theme_style':'terrazzo'});
      Object.assign(task, {
        title:'整理复盘材料', startMin:900, duration:120, priority:'P1', tagId:'work',
        note:'会议记录：\r\n' + '待确认事项\n完成：这行仍属于备注\n'.repeat(40) + '附件索引',
        subtasks:['整理提纲','确认时间'].map(id=>({id,text:id,done:false,schedule:null})),
      });
      state.snap.tasks.push({...task,id:'brief',title:'短任务',startMin:1035,duration:30,note:'x'.repeat(3000),subtasks:[]});
      state.snap.tasks.push({...task,id:'parent',mode:'flex',title:'复盘',note:'',subtasks:[
        {id:'child',text:'收集反馈',done:false,schedule:{date:day,startMin:810,duration:30}},
      ]});
      state.occurrences = [{...rule,id:'repeat',ruleId:rule.id,title:'每日记录',occurrenceDate:day,startMin:855,done:false,skipped:false}];
      state.sessions = [task.id,task.id,'parent','repeat'].map(taskId=>({
        taskId,subtaskId:taskId==='parent' ? 'child' : null,date:day,actualSeconds:1500,
      }));
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{state.copied=text;}}});
    }
    if (location.search === '?focus-review') {
      Object.assign(task, {title:'整理季度复盘', tagId:'work', subtasks:[{id:'child',text:'核实本周数据',done:false,schedule:null}]});
      state.snap.tags[0].name = '工作';
      state.snap.tasks.slice(1).forEach((item, i) => { item.title = ['准备分享提纲','整理会议记录','确认下周安排'][i]; });
      state.snap.tasks.push({...task, id:'short', title:'简短安排', startMin:720, duration:15, subtasks:[]});
      const record = (date, taskId, taskTitleSnapshot, subtaskId=null) => ({
        date, taskId, subtaskId, taskTitleSnapshot, plannedMinutes:25, actualSeconds:1500,
        startedAt:date+'T00:30:00Z', endedAt:date+'T00:55:00Z',
      });
      state.sessions = [
        record(day,task.id,'核实本周数据','child'), record('2026-09-29',task.id,task.title),
        record('2026-09-28',null,null), record('2026-09-25','removed','归档材料'),
        record('2026-09-21','Timeline drop','准备分享提纲'), record('2026-09-19','short','简短安排'),
      ];
    }
  }
  if (mode === 'navigation') {
    state.snap.tags = [{id:'work',name:'工作',color:'blue'}, {id:'study',name:'学习',color:'emerald'}];
    const pad = n => String(n).padStart(2, '0');
    const shift = delta => {
      const d = new Date(Date.UTC(2026, 9, 1 + delta));
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    };
    state.snap.tasks = [
      ...Array.from({length: 14}, (_, i) => {
        const dt = i < 6 ? day : shift(i - 5);
        return {...task, id:`nav-tl-${i}`, title:`Nav timeline ${i+1}`, mode:'timeline', tagId:i%2===0?'work':'study', priority:i%3===0?'P1':'', done:i%4===0, date:dt, startMin:480 + (i % 8) * 60, duration:45, dateStart:dt, dateEnd:dt};
      }),
      ...Array.from({length: 14}, (_, i) => {
        const dt = shift(-(i + 1));
        return {...task, id:`nav-past-${i}`, title:`Nav past ${i+1}`, mode:'timeline', tagId:'work', priority:i%2===0?'P2':'', done:true, date:dt, startMin:540 + (i % 6) * 60, duration:60, dateStart:dt, dateEnd:dt};
      }),
      ...Array.from({length: 12}, (_, i) => ({
        ...task, id:`nav-flex-${i}`, title:`Nav flex ${i+1}`, mode:'flex', tagId:'study', priority:i===0?'P1':'', done:false, date:day, startMin:0, duration:60, dateStart:day, dateEnd:shift(2),
        note: i === 0 ? '月视图备注行测试' : '',
        subtasks: i === 0 ? Array.from({length: 14}, (_, j) => ({id:`nf-sub-${j}`, text:`长子任务项 ${j+1}`, done:j<2, completedAt:null, schedule:null})) : [],
      })),
      ...Array.from({length: 16}, (_, i) => ({
        ...task, id:`nav-pool-${i}`, title:`Nav pool ${i+1}`, mode:'pool', tagId:i%2===0?'work':'study', priority:i%3===0?'P1':'', done:false, date:day, startMin:0, duration:30, dateStart:day, dateEnd:day,
      })),
      ...Array.from({length: 16}, (_, i) => {
        const dt = shift(i + 2);
        return {...task, id:`nav-up-${i}`, title:`Nav upcoming ${i+1}`, mode:'timeline', tagId:'work', priority:i%4===0?'P1':'', done:false, date:dt, startMin:600 + (i % 6) * 45, duration:45, dateStart:dt, dateEnd:dt};
      }),
    ];
    const mkRule = (id, title, active) => ({
      id, title, note:'', tagId:'work', priority:'', frequency:'daily', weekdays:[], monthDay:null,
      mode:'timeline', startMin:540, duration:30, startsOn:'2026-09-01', endsOn:null, active, createdAt:day, updatedAt:day,
    });
    state.snap.recurringRules = Array.from({length: 16}, (_, i) => mkRule(`rule-a-${i}`, `Active rule ${i+1}`, true));
    state.snap.archivedRecurringRules = Array.from({length: 16}, (_, i) => mkRule(`rule-z-${i}`, `Archived rule ${i+1}`, false));
    state.snap.trash = Array.from({length: 18}, (_, i) => ({...task, id:`trash-${i}`, title:`Deleted task ${i+1}`, deletedAt:day}));
  }
  if (mode === 'backup') {
    state.events = new Map();
    state.emit = (event,payload) => {
      for (const [id,name] of state.events) if (event === name) ls[id-1]({event,id,payload});
    };
    state.backup = {token:'verified-backup', fileName:`${'很长的文件名'.repeat(20)}.dayweave-backup`,
      exportedAt:'2026-10-01T09:00:00+08:00', tasks:4, trash:2, drafts:1, recurringRules:3};
  }
  window.__TAURI_INTERNALS__ = {metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:cb=>ls.push(cb),unregisterCallback:()=>{},invoke:async(cmd,args)=>{
    calls.push({cmd,args:structuredClone(args)});
    if(state.fail.has(cmd)) throw 'audit injected SQLite write failure';
    if (state.defer.has(cmd)) {
      const reply = await new Promise((resolve,reject)=>state.pending.push({cmd,args,resolve,reject}));
      if (cmd === 'check_floating_shortcut') return reply;
    }
    switch(cmd) {
      case 'plugin:event|listen':
        state.events?.set(args.handler,args.event);
        return args.handler;
      case 'plugin:event|unlisten':
        state.events?.delete(args.eventId);
        return null;
      case 'set_floating_visible':
        state.floating.visible = args.visible;
        return structuredClone(state.floating);
      case 'get_workspace_snapshot': return structuredClone(state.snap);
      case 'sync_status': return structuredClone(state.cloud || {auto:false,conflicts:[],pending:0});
      case 'sync_preview': {
        const isNew = Boolean(state.cloudNewSpace);
        const isEmptyLocal = Boolean(state.cloudEmptyLocal);
        if (args.probe) return {newSpace: isNew};
        if (isEmptyLocal) {
          return {token:'preview-empty-local',newSpace:false,local:1,remote:124,same:4,different:0,conflicts:0,deleted:1,cloudDeleted:0,emptyLocal:true,
            details:[{type:'tags',title:'重要跟进',state:'移除'}],devices:[{name:'办公室电脑',at:'2026-10-01T09:12:00+08:00'}]};
        }
        return isNew
          ? {token:'preview-new',newSpace:true,local:12,remote:0,same:0,different:0,conflicts:0,deleted:0,cloudDeleted:0,emptyLocal:false,
              recoveryKey:'dwk_mockRecoveryKeyForAuditOnly1234567890',details:[],devices:[]}
          : {token:'preview-only',newSpace:false,local:5,remote:10,same:100,different:1,conflicts:1,deleted:0,cloudDeleted:0,emptyLocal:false,
              details:[{type:'tasks',title:'产品评审会议',state:'待确认'}],devices:[{name:'办公室电脑',at:'2026-10-01T09:12:00+08:00'}]};
      }
      case 'sync_choose_base': return {id:'base-1',fileName:'shared-base.dayweave-backup'};
      case 'sync_choose_safe': return {token:'safe-1',fileName:'同步前-20261001-090000.dw-safe'};
      case 'sync_save_recovery_key': return '今序恢复密钥-20261001-090000.txt';
      case 'sync_open_safe': return {token:'restore-safe-1',fileName:'同步前-20261001-090000.dw-safe',exportedAt:'2026-10-01T09:00:00+08:00',tasks:3,notes:1,noteGroups:1,trash:0,drafts:0,recurringRules:0};
      case 'sync_refresh_access': state.cloud = {...state.cloud, error:undefined, pending:0}; return null;
      case 'sync_resolve': state.cloud.conflicts=[];return null;
      case 'update_note': {
        const note = state.snap.notes.find(n => n.id === args.noteId);
        const saved = { ...note, ...args.input, updatedAt: new Date(Date.parse(note.updatedAt) + 1000).toISOString() };
        if (args.expectedUpdatedAt !== note.updatedAt) {
          saved.id = 'conflict-' + state.snap.notes.length;
          saved.title += '（冲突副本）';
          state.snap.notes.unshift(saved);
        } else Object.assign(note, saved);
        return structuredClone(saved);
      }
      case 'pomodoro_target_stats':
        return (state.sessions || []).filter(s => s.taskId).map(s => ({
          taskId:s.taskId, subtaskId:s.subtaskId, count:1, seconds:s.actualSeconds,
          todayCount:Number(s.date===args.today), todaySeconds:s.date===args.today ? s.actualSeconds : 0,
        }));
      case 'pomodoro_history': {
        const scope = args.scope;
        return structuredClone((state.sessions || []).filter(s => scope.kind === 'task'
          ? s.taskId === scope.taskId : s.date >= scope.from && s.date <= scope.to));
      }
      case 'export_workspace_backup': return state.exportPath ?? null;
      case 'preview_workspace_backup': return state.cancelPicker ? null : structuredClone(state.backup);
      case 'cancel_workspace_restore': return null;
      case 'restore_workspace_backup':
        if (args.token !== state.backup.token) throw '无效预览';
        state.snap.tasks = [{...task,id:'restored',title:'备份恢复后的任务'}];
        state.emit('workspace-updated', 'restored');
        return 'C:/fake/backups/恢复前.dayweave-backup';
      case 'reveal_exported_file': return null;
      case 'get_pomodoro_window_state':
      case 'set_pomodoro_dock_collapsed':
      case 'set_pomodoro_window_mini':
      case 'toggle_pomodoro_window':
      case 'open_pomodoro_window': {
        const win = state.pomodoroWindow ??= {visible:false,mini:false,alwaysOnTop:true,avoidSidebar:true,dodging:false};
        if (cmd==='toggle_pomodoro_window') win.visible=!win.visible;
        if (cmd==='open_pomodoro_window') win.visible=true;
        if (cmd==='set_pomodoro_window_mini') win.mini=args.mini;
        if (cmd==='set_pomodoro_dock_collapsed') win.dockCollapsed=args.collapsed;
        const pStatus = state.pomodoro?.status ?? 'idle';
        win.dockSlim = Boolean(win.dockedEdge) && Boolean(win.dockCollapsed) && (pStatus === 'idle' || pStatus === 'paused');
        return structuredClone(win);
      }
      case 'get_pomodoro_state': {
        state.pomodoro ??= {
          revision:0, generation:0, phaseId:0, ready:false, phase:'focus', status:'idle', totalSeconds:1500, remainingSeconds:1500,
          graceRemainingSeconds:0, flowSeconds:0,
          boundTaskId:null, boundSubtaskId:null, boundTitle:null, boundMeta:null,
          todayCompletedCount:0, todayFocusMinutes:0,
          settings:{focusMinutes:25,shortBreakMinutes:5,longBreakMinutes:15,roundsPerCycle:4,autoStartBreak:true,afterFocus:'break',soundEnabled:true,muteScheduleReminder:true,keepDockedVisible:false},
        };
        return structuredClone(state.pomodoro);
      }
      case 'pomodoro_start':
      case 'pomodoro_bind_task':
      case 'pomodoro_toggle':
      case 'pomodoro_reset':
      case 'pomodoro_skip':
      case 'pomodoro_add_minutes':
      case 'pomodoro_enter_flow':
      case 'pomodoro_finish_flow':
      case 'pomodoro_hold_grace':
      case 'update_pomodoro_settings':
      case 'play_pomodoro_chime': {
        if (cmd === 'play_pomodoro_chime') return null;
        const p = state.pomodoro ??= {
          revision:0, generation:0, phaseId:0, ready:false, phase:'focus', status:'idle', totalSeconds:1500, remainingSeconds:1500,
          graceRemainingSeconds:0, flowSeconds:0,
          boundTaskId:null, boundSubtaskId:null, boundTitle:null, boundMeta:null,
          todayCompletedCount:0, todayFocusMinutes:0,
          settings:{focusMinutes:25,shortBreakMinutes:5,longBreakMinutes:15,roundsPerCycle:4,autoStartBreak:true,afterFocus:'break',soundEnabled:true,muteScheduleReminder:true,keepDockedVisible:false},
        };
        if (cmd === 'pomodoro_hold_grace') return structuredClone(p);
        const phaseSecs = (ph) => 60 * (ph==='focus' ? p.settings.focusMinutes : ph==='short' ? p.settings.shortBreakMinutes : p.settings.longBreakMinutes);
        if (cmd === 'update_pomodoro_settings') {
          p.settings = {...args.settings};
          if (p.status === 'idle') { p.totalSeconds = phaseSecs(p.phase); p.remainingSeconds = p.totalSeconds; }
        } else if (cmd === 'pomodoro_enter_flow') {
          p.status = 'flow';
          p.graceRemainingSeconds = 0;
          p.flowSeconds = Math.max(p.flowSeconds ?? 0, 1);
        } else if (cmd === 'pomodoro_finish_flow') {
          const extraMins = Math.floor((p.flowSeconds ?? 0) / 60);
          p.todayFocusMinutes += extraMins;
          p.flowSeconds = 0;
          p.graceRemainingSeconds = 0;
          p.phaseId++;
          if (args.startBreak) {
            p.phase = p.todayCompletedCount > 0 && p.todayCompletedCount % p.settings.roundsPerCycle === 0 ? 'long' : 'short';
            p.status = 'running';
          } else {
            p.phase = 'focus';
            p.status = 'idle';
          }
          p.ready = false;
          p.totalSeconds = phaseSecs(p.phase);
          p.remainingSeconds = p.totalSeconds;
        } else if (cmd === 'pomodoro_start' || cmd === 'pomodoro_toggle' || cmd === 'pomodoro_bind_task') {
          const input = args.input ?? {};
          if (input.expectedGeneration !== undefined && input.expectedGeneration !== p.generation) throw '计时状态已变化';
          const busy = p.status !== 'idle';
          const changed = (input.taskId !== undefined || input.title !== undefined)
            && ((input.taskId ?? null) !== p.boundTaskId || (input.subtaskId ?? null) !== p.boundSubtaskId);
          if (cmd === 'pomodoro_start' && !input.replace && busy && ((input.phase && input.phase !== p.phase) || changed)) throw '需要确认';
          if (cmd === 'pomodoro_bind_task' && !input.replace && busy && p.phase === 'focus' && changed) throw '需要确认';
          if (cmd === 'pomodoro_toggle' && p.status !== 'idle') {
            p.status = p.status === 'running' ? 'paused' : 'running';
          } else {
            if (cmd !== 'pomodoro_bind_task') {
              const restart = input.replace || p.status === 'idle';
              if (input.phase && (restart || input.phase !== p.phase)) {
                p.phase = input.phase;
                p.totalSeconds = phaseSecs(p.phase);
                p.remainingSeconds = p.totalSeconds;
              }
              p.status = 'running';
              p.ready = false;
            }
            if (input.taskId !== undefined || input.title !== undefined) {
              p.boundTaskId = input.taskId ?? null;
              p.boundSubtaskId = input.subtaskId ?? null;
              p.boundTitle = input.title ?? null;
              p.boundMeta = input.meta ?? null;
            }
          }
        } else if (cmd === 'pomodoro_reset') {
          if (args.expectedGeneration !== undefined && args.expectedGeneration !== p.generation) throw '计时状态已变化';
          p.phaseId++;
          p.ready = false;
          p.phase = args.phase ?? p.phase;
          p.status = 'idle';
          p.totalSeconds = phaseSecs(p.phase);
          p.remainingSeconds = p.totalSeconds;
        } else if (cmd === 'pomodoro_skip') {
          if (args.expectedGeneration !== undefined && args.expectedGeneration !== p.generation) throw '计时状态已变化';
          p.phaseId++;
          p.ready = true;
          p.phase = p.phase === 'focus' ? ((p.todayCompletedCount + 1) % p.settings.roundsPerCycle === 0 ? 'long' : 'short') : 'focus';
          p.status = 'idle';
          p.totalSeconds = phaseSecs(p.phase);
          p.remainingSeconds = p.totalSeconds;
        } else if (cmd === 'pomodoro_add_minutes') {
          p.totalSeconds += args.minutes * 60;
          p.remainingSeconds += args.minutes * 60;
        }
        p.revision += 1;
        p.generation += 1;
        const snapPomo = structuredClone(p);
        state.emit?.('pomodoro:state-updated', snapPomo);
        return snapPomo;
      }
      case 'get_floating_state':
        if (mode === 'subtasks') return (state.floating ??= {theme:'dark', view:'today', locked:false});
        return mode === 'consistency' ? structuredClone(state.floating) : null;
      case 'check_floating_shortcut': return args.shortcut === state.floating?.shortcut ? 'active' : 'available';
      case 'set_floating_shortcut':
        state.floating = {...state.floating, shortcut:args.shortcut};
        return structuredClone(state.floating);
      case 'set_floating_locked':
        state.floating = {...(state.floating ?? {theme:'dark', view:'today'}), locked: Boolean(args.locked)};
        return structuredClone(state.floating);
      case 'set_floating_view':
        state.floating = {...(state.floating ?? {theme:'dark', view:'today', locked:false}), view: args.view};
        return structuredClone(state.floating);
      case 'update_floating_drag': return 'none';
      case 'list_recurring_occurrences_range': return state.occurrences.filter(o=>o.occurrenceDate>=args.fromDate && o.occurrenceDate<=args.toDate);
      case 'set_ui_setting':
        state.snap.settings[args.key] = args.value;
        if (mode === 'updates') sessionStorage.setItem('update-preferences', JSON.stringify(state.snap.settings));
        return null;
      case 'plugin:opener|open_url': return null;
      case 'get_app_update_info': return state.updateInfo ?? {version:'0.2.11',enabled:false};
      case 'check_app_update': return state.availableVersion ?? null;
      case 'download_app_update':
      case 'install_app_update': return null;
      case 'create_tag_pair': {
        const {parentName,name,color} = args;
        if (state.snap.tags.some(t=>[parentName,name].includes(t.name))) throw '标签已存在';
        const parent = {id:'parent-'+calls.length,name:parentName,color,parentId:''};
        const child = {id:'child-'+calls.length,name,color,parentId:parent.id};
        state.snap.tags.push(parent,child);
        return [parent,child];
      }
      case 'create_tag': {
        const clean = String(args.name ?? '').trim().replace(/^#/, '').trim();
        if (!clean || [...clean].length > 24) throw '标签名称必须为 1 至 24 个字符';
        if (state.snap.tags.some(t => t.name.toLowerCase() === clean.toLowerCase())) {
          throw `标签「${clean}」已存在`;
        }
        const parentId = String(args.parentId ?? '').trim();
        let color = args.color || 'blue';
        if (parentId) {
          const parent = state.snap.tags.find(t => t.id === parentId);
          if (!parent) throw '找不到指定的父标签';
          if (parent.parentId) throw '二级标签下不能再创建子标签';
          color = parent.color;
        }
        const created = { id: 'tg-' + calls.length, name: clean, color, parentId };
        state.snap.tags.push(created);
        return created;
      }
      case 'delete_tag': {
        state.snap.tags = state.snap.tags.filter(t=>t.id!==args.tagId);
        for (const d of state.snap.drafts) if (d.tagId===args.tagId) d.tagId='';
        return null;
      }
      case 'get_autostart_enabled': return false;
      case 'create_task': {
        if (args.fromDraftId && !state.snap.drafts.some(d=>d.id===args.fromDraftId)) throw 'missing draft';
        const saved = {...task,...args.input,id:'created-'+calls.length};
        state.snap.tasks.push(saved);
        state.snap.drafts = state.snap.drafts.filter(d=>d.id!==args.fromDraftId);
        return saved;
      }
      case 'set_subtask_done':
      case 'set_subtask_schedule': {
        const parent = state.snap.tasks.find(t=>t.id===args.taskId);
        const sub = parent?.subtasks.find(s=>s.id===args.subtaskId);
        if (!sub) throw Error('Unknown subtask ID');
        if (cmd === 'set_subtask_done') {
          if (typeof args.done !== 'boolean') throw Error('Expected desired state, not toggle');
          if (sub.done !== args.done) Object.assign(sub,{done:args.done,completedAt:args.done ? new Date().toISOString() : null,autoCompletedByParent:false});
        } else {
          const p = args.schedule;
          if (sub.done || parent.mode !== 'flex' || (p !== null && (!p || p.date < parent.dateStart || p.date > parent.dateEnd || !Number.isInteger(p.startMin) || !Number.isInteger(p.duration) || p.startMin < 0 || p.duration <= 0 || p.startMin+p.duration > 1440))) throw Error('Invalid subtask schedule');
          sub.schedule = structuredClone(p);
        }
        return structuredClone(parent);
      }
      case 'update_task_schedules': {
        if (mode !== 'overdue') throw Error('Unexpected overdue write');
        const saved = args.changes.map(({taskId,expectedUpdatedAt,schedule}) => {
          const prior = state.snap.tasks.find(t=>t.id===taskId);
          if (!prior || prior.updatedAt !== expectedUpdatedAt) throw Error('任务已变更');
          if (prior.subtasks.some(s=>s.schedule && (schedule.mode!=='flex' || s.schedule.date<schedule.dateStart || s.schedule.date>schedule.dateEnd))) throw Error('子任务安排冲突');
          const nowIso = new Date().toISOString();
          const subtasks = prior.done !== schedule.done
            ? prior.subtasks.map(s => schedule.done
              ? (s.done ? s : {...s, done:true, completedAt:nowIso, autoCompletedByParent:true})
              : (s.autoCompletedByParent ? {...s, done:false, completedAt:null, autoCompletedByParent:false} : s))
            : prior.subtasks;
          return {...prior,...schedule,subtasks,updatedAt:`version-${calls.length}`};
        });
        state.snap.tasks = state.snap.tasks.map(task=>saved.find(item=>item.id===task.id) ?? task);
        return structuredClone(saved);
      }
      case 'update_task': {
        const i = state.snap.tasks.findIndex(t=>t.id===args.taskId);
        const prev = state.snap.tasks[i];
        const {changedSubtaskDoneIds, ...input} = args.input;
        const saved = {...prev,...input};
        if (mode === 'subtasks') {
          const nowIso = new Date().toISOString();
          const explicitIds = new Set();
          saved.subtasks = input.subtasks.map(draft => {
            const old = prev.subtasks.find(s=>s.id===draft.id);
            if (!old) {
              explicitIds.add(draft.id);
              const autoByParent = Boolean(draft.done && input.done && draft.autoCompletedByParent);
              return {id:draft.id,text:draft.text,done:draft.done,completedAt:draft.done ? nowIso : null,schedule:null,autoCompletedByParent:autoByParent};
            }
            const changed = changedSubtaskDoneIds ? changedSubtaskDoneIds.includes(draft.id) : draft.done !== old.done;
            if (changed) explicitIds.add(draft.id);
            const done = changed ? draft.done : old.done;
            const completedAt = changed && done !== old.done ? (done ? nowIso : null) : old.completedAt ?? null;
            const autoCompletedByParent = changed ? false : Boolean(old.autoCompletedByParent);
            const base = {id:draft.id,text:draft.text,done,completedAt,schedule:old.schedule ?? null};
            return old.autoCompletedByParent !== undefined || autoCompletedByParent ? {...base, autoCompletedByParent} : base;
          });
          if (prev.done !== input.done) {
            saved.subtasks = saved.subtasks.map(s => {
              if (explicitIds.has(s.id)) return s;
              if (input.done) return s.done ? s : {...s, done:true, completedAt:nowIso, autoCompletedByParent:true};
              return s.autoCompletedByParent ? {...s, done:false, completedAt:null, autoCompletedByParent:false} : s;
            });
          }
        }
        state.snap.tasks[i]=saved;
        return structuredClone(saved);
      }
      case 'upsert_draft': { const saved = {...args.input,id:args.input.id||'draft-'+calls.length,updatedAt:day}; state.snap.drafts = [...state.snap.drafts.filter(d=>d.id!==saved.id),saved]; return saved; }
      case 'soft_delete_task': {
        const target = state.snap.tasks.find(t=>t.id===args.taskId);
        const deleted = {...target,deletedAt:day,updatedAt:day};
        state.snap.tasks = state.snap.tasks.filter(t=>t.id!==args.taskId);
        state.snap.trash = [deleted, ...state.snap.trash];
        return deleted;
      }
      case 'restore_task': {
        const target = state.snap.trash.find(t=>t.id===args.taskId);
        const restored = {...target,deletedAt:null,updatedAt:day};
        state.snap.trash = state.snap.trash.filter(t=>t.id!==args.taskId);
        state.snap.tasks = [restored, ...state.snap.tasks];
        return restored;
      }
      case 'purge_task': state.snap.trash = state.snap.trash.filter(t=>t.id!==args.taskId); return null;
      case 'empty_trash': {
        const key = args.kind === 'task' ? 'trash' : args.kind === 'note' ? 'trashedNotes' : null;
        if (!key) throw new Error('Missing trash category');
        const count = state.snap[key].length;
        state.snap[key] = [];
        return count;
      }
      case 'create_recurring_rule': { const id = state.snap.recurringRules.length || state.snap.archivedRecurringRules.length ? 'rule-' + calls.length : 'rule-a'; const saved = {...args.input,id,createdAt:day,updatedAt:day}; state.snap.recurringRules.push(saved); return saved; }
      case 'update_recurring_rule': { const saved = {...state.snap.recurringRules[0],...args.input}; state.snap.recurringRules[0]=saved; return saved; }
      case 'archive_recurring_rule': {
        const rule = state.snap.recurringRules.find(r=>r.id===args.ruleId);
        const archived = {...rule,active:false,updatedAt:day};
        state.snap.recurringRules = state.snap.recurringRules.filter(r=>r.id!==args.ruleId);
        state.snap.archivedRecurringRules = [archived, ...state.snap.archivedRecurringRules.filter(r=>r.id!==args.ruleId)];
        return archived;
      }
      case 'restore_recurring_rule': {
        const rule = state.snap.archivedRecurringRules.find(r=>r.id===args.ruleId);
        const restored = {...rule,active:true,updatedAt:day};
        state.snap.archivedRecurringRules = state.snap.archivedRecurringRules.filter(r=>r.id!==args.ruleId);
        state.snap.recurringRules = [restored, ...state.snap.recurringRules.filter(r=>r.id!==args.ruleId)];
        return restored;
      }
      case 'delete_recurring_rule': {
        const exists = state.snap.recurringRules.some(r=>r.id===args.ruleId) || state.snap.archivedRecurringRules.some(r=>r.id===args.ruleId);
        if (!exists) throw Error('找不到指定重复规则');
        state.snap.recurringRules = state.snap.recurringRules.filter(r=>r.id!==args.ruleId);
        state.snap.archivedRecurringRules = state.snap.archivedRecurringRules.filter(r=>r.id!==args.ruleId);
        state.occurrences = state.occurrences.filter(o=>o.ruleId!==args.ruleId);
        return null;
      }
      default: return null;
    }
  }};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener:()=>{}};
}
async function testFloatingShortcuts({rpc,js,evaluate,wait,press,byText,pointerByText,defer,log}) {
  const row = '#dw-settings-section-floating .dw-shortcut-setting';
  const panel = `${row} .dw-shortcut-editor`;
  const input = `${panel} input[aria-label="录入快捷键"]`;
  const trigger = `${row} .dw-shortcut-trigger`;
  const toggle = `${row} [role=switch][aria-label="启用全局呼出与快录快捷键"]`;
  const resetBtn = `${row} .dw-shortcut-reset-btn`;
  const check = 'check_floating_shortcut';
  const set = 'set_floating_shortcut';
  const saved = 'Alt+Shift+Space';
  const normalized = 'Ctrl+Alt+Shift+Win+F11';
  const waiting = '正在检测…';
  const available = 'Windows 当前可注册';
  const occupied = '该快捷键已被占用，请换一组。';
  const invalid = '请按至少一个修饰键和一个受支持的主键。';
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const hasText = (selector,text) => `${query(selector)}?.innerText.includes(${JSON.stringify(text)})`;
  const status = text => wait(hasText(panel,text));
  const preview = value => wait(`${query(input)}?.value === ${JSON.stringify(value)}`);
  const displayed = chord => wait(
    chord
      ? `${query(trigger)}?.getAttribute('aria-label')?.includes(${JSON.stringify(chord)}) && [...document.querySelectorAll(${JSON.stringify(`${trigger} .dw-shortcut-keycap`)})].map(el=>el.textContent.trim()).join('+') === ${JSON.stringify(chord)}`
      : `${query(trigger)}?.innerText.includes('已关闭') && ${query(toggle)}?.getAttribute('aria-checked') === 'false'`
  );
  const button = label => pointerByText(`${panel} button`,label);
  const saveButton = `[...document.querySelectorAll(${JSON.stringify(`${panel} button`)})].find(b=>b.textContent.includes('保存'))`;
  const saveBlocked = `(${saveButton}?.disabled || ${saveButton}?.getAttribute('aria-disabled') === 'true')`;
  const calls = cmd => js(c=>audit.calls.filter(x=>x.cmd===c).map(x=>x.args),cmd);
  const pending = (cmd,shortcut) => wait(`audit.pending.some(p=>p.cmd===${JSON.stringify(cmd)} && p.args.shortcut===${JSON.stringify(shortcut)})`);
  const settle = (cmd,shortcut,reply,reject=false) => js((c,s,r,failed)=>{
    const index = audit.pending.findIndex(p=>p.cmd===c && p.args.shortcut===s);
    if (index < 0) throw Error(`No pending ${c} for ${s}`);
    const [request] = audit.pending.splice(index,1);
    if (failed) request.reject(r); else request.resolve(r);
  },cmd,shortcut,reply,reject);
  const paint = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const focused = `document.activeElement.matches(${JSON.stringify(input)})`;
  const pointerOn = async selector => {
    const {x,y} = await js(s=>{
      const el = document.querySelector(s);
      el.scrollIntoView({block:'center'});
      const r = el.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    },selector);
    await rpc('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
    await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  };
  const open = async () => {
    await pointerOn(trigger);
    await wait(focused);
    assert.equal(await evaluate(`${query(input)}.readOnly`),true);
  };
  const closed = () => wait(`!${query(panel)} && document.activeElement === ${query(trigger)}`);
  const stroke = async (key,modifiers=0,autoRepeat=false) => {
    // CDP modifier bits: Alt=1, Ctrl=2, Meta=4, Shift=8.
    const code = key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const windowsVirtualKeyCode = {Tab:9,' ':32,F11:122,F12:123}[key] ?? key.toUpperCase().charCodeAt(0);
    await rpc('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode,modifiers,autoRepeat});
    await rpc('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode,modifiers});
  };

  await displayed(saved);
  assert.equal(await evaluate(`Boolean(${query(`${row} [role=combobox]`)})`),false,'redundant preset combobox should be removed');
  assert.equal(await evaluate(`Boolean(${query(resetBtn)})`),true,'non-default saved shortcut should expose reset-to-default');
  await open();
  await press('Tab');
  assert.equal(await evaluate(`!(${focused}) && !!document.activeElement.closest(${JSON.stringify(panel)})`),true,
    'bare Tab must navigate to another editor control, not record a shortcut');
  await press('Tab',8);
  await wait(focused);
  await stroke('a');
  await status(invalid);
  await wait(saveBlocked);
  await evaluate(`${saveButton}.click()`);
  assert.deepEqual(await calls(check),[],'bare Tab and unmodified letters must not probe');
  assert.deepEqual(await calls(set),[],'invalid candidate must not write');

  await stroke(' ',9);
  await preview(saved);
  await paint();
  assert.equal(await evaluate(saveBlocked),true,'unchanged binding must not be savable');
  const initialChecks = await calls(check);
  assert.ok(initialChecks.length === 0 || (initialChecks.length === 1 && initialChecks[0].shortcut === saved));

  await defer(check);
  await stroke('F11',2);
  await preview('Ctrl+F11');
  await pending(check,'Ctrl+F11');
  await status(waiting);
  await wait(saveBlocked);
  await evaluate(`${saveButton}.click()`);
  assert.deepEqual(await calls(set),[],'pending detection must block writes');
  await stroke('Tab',2);
  await preview('Ctrl+Tab');
  await wait(focused);
  await pending(check,'Ctrl+Tab');
  await settle(check,'Ctrl+Tab','occupied');
  await status(occupied);
  await settle(check,'Ctrl+F11','available');
  await paint();
  assert.equal(await evaluate(`${hasText(panel,occupied)} && ${query(input)}.value==='Ctrl+Tab' && ${saveBlocked}`),true,
    'older available response must not unblock the newer occupied candidate');

  await stroke('k',1);
  await pending(check,'Alt+K');
  await settle(check,'Alt+K','reserved');
  await status('Windows 不允许注册此快捷键，请换一组。');
  await wait(saveBlocked);

  await stroke('u',2);
  await pending(check,'Ctrl+U');
  await settle(check,'Ctrl+U','unsupported');
  await wait(`!${hasText(panel,waiting)}`);
  assert.equal(await evaluate(`!${hasText(panel,available)} && ${saveBlocked}`),true,
    'unsupported environments must not claim that Windows can register the shortcut');

  await stroke('F11',15);
  await preview(normalized);
  await pending(check,normalized);
  const probeError = 'audit: shortcut detection failed';
  await settle(check,normalized,probeError,true);
  await status('暂无法检测，请重试。');
  assert.equal(await evaluate(hasText(panel,probeError)),false,'show a retry instruction rather than a raw detection exception');
  assert.equal(await evaluate(hasText(panel,'重试检测')),false,'retry button must not be rendered');
  await wait(saveBlocked);
  await js(s=>document.querySelector(s).focus(),input);
  await stroke('F11',15);
  await pending(check,normalized);
  await status(waiting);
  await settle(check,normalized,'available');
  await status(available);
  await wait(`!${saveBlocked}`);
  await js(s=>document.querySelector(s).focus(),input);
  await stroke('q',2,true);
  await paint();
  assert.equal(await evaluate(`${query(input)}.value`),normalized,'auto-repeat must leave the candidate unchanged');
  await stroke('F12',2);
  await status(invalid);
  await wait(saveBlocked);
  await evaluate(`${saveButton}.click()`);
  assert.deepEqual(await calls(set),[],'F12 must block save even after an available candidate');

  await stroke('h',2);
  await pending(check,'Ctrl+H');
  await button('取消');
  await closed();
  await open();
  // Recording the same candidate again must not make the canceled probe current.
  await stroke('h',2);
  await wait(`audit.pending.filter(p=>p.cmd===${JSON.stringify(check)} && p.args.shortcut==='Ctrl+H').length===2`);
  await settle(check,'Ctrl+H','occupied');
  await paint();
  assert.equal(await evaluate(`${hasText(panel,waiting)} && !${hasText(panel,occupied)} && ${query(input)}.value==='Ctrl+H' && ${saveBlocked}`),true,
    'reply after cancellation must not affect a new recording');
  assert.deepEqual(await calls(set),[],'cancel must not write');
  await settle(check,'Ctrl+H','available');
  await status(available);
  await wait(`!${saveBlocked}`);
  await defer(set);
  await evaluate(`{const b=${saveButton}; b.click(); b.click();}`);
  await pending(set,'Ctrl+H');
  await wait(saveBlocked);
  await evaluate(`${saveButton}.click()`);
  assert.deepEqual(await calls(set),[{shortcut:'Ctrl+H'}],'duplicate saves during apply must send only one IPC');
  const applyError = 'audit: hotkey became occupied after probing';
  await settle(set,'Ctrl+H',applyError,true);
  await status(applyError);
  await preview('Ctrl+H');
  await displayed(saved);
  assert.equal(await evaluate('audit.floating.shortcut'),saved,'failed registration must retain the stored binding');

  await js((c,s)=>{audit.defer.delete(c);audit.defer.delete(s);},check,set);
  await js(s=>document.querySelector(s).focus(),input);
  await stroke('j',2);
  await status(available);
  await wait(`!${saveBlocked}`);
  await button('保存');
  await wait(`!${query(panel)} && audit.floating.shortcut==='Ctrl+J'`);
  await displayed('Ctrl+J');
  assert.deepEqual(await calls(check),[...initialChecks,
    ...['Ctrl+F11','Ctrl+Tab','Alt+K','Ctrl+U',normalized,normalized,'Ctrl+H','Ctrl+H','Ctrl+J'].map(shortcut=>({shortcut})),
  ]);

  await pointerOn(resetBtn);
  await wait(`audit.floating.shortcut==='Ctrl+Alt+D'`);
  await displayed('Ctrl+Alt+D');
  assert.equal(await evaluate(`Boolean(${query(resetBtn)})`),false,'reset button hides once default shortcut is active');
  assert.equal(await evaluate(`${hasText(trigger,'默认')}`),true,'default shortcut shows subtle default badge');

  await pointerOn(toggle);
  await wait(`audit.floating.shortcut===''`);
  await displayed('');
  await pointerOn(toggle);
  await wait(`audit.floating.shortcut==='Ctrl+Alt+D'`);
  await displayed('Ctrl+Alt+D');

  // Verify Windows IME Ctrl+Space (key="Process", code="Space", vk=229) is still recorded instead of staying stuck on held Ctrl.
  await open();
  await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:2});
  await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Process',code:'Space',windowsVirtualKeyCode:229,modifiers:2});
  await rpc('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32,modifiers:2});
  await rpc('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:0});
  await preview('Ctrl+Space');
  await status(available);
  await press('Escape');
  await closed();

  // Some IMEs expose Space only on release, or strip the modifier flags from the Process event.
  for (const processCode of ['Space','Unidentified',null]) {
    await open();
    const before = (await calls(check)).length;
    await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:2});
    if (processCode) {
      await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Process',code:processCode,windowsVirtualKeyCode:229,modifiers:processCode==='Space'?0:2});
      if (processCode==='Space') await preview('Ctrl+Space');
    }
    await rpc('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32,modifiers:2});
    await rpc('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:0});
    await preview('Ctrl+Space');
    await status(available);
    assert.deepEqual((await calls(check)).slice(before),[{shortcut:'Ctrl+Space'}],'each Ctrl+Space gesture must trigger exactly one probe');
    await press('Escape');
    await closed();
  }

  // Verify focus-steal interception hint (e.g. Win+Space handled by OS/other app) and zero-trigger click composer.
  await open();
  await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:4});
  await evaluate(`window.dispatchEvent(new Event('blur'))`);
  await status('按住 Win 时失焦');
  await defer(check);
  await button('改用点选组合');
  const keySelect = `${panel} [role=combobox][aria-label="选择主键"]`;
  const keyOptions = `[role=listbox][aria-label="选择主键"] [role=option]`;
  await wait(`${query(`${panel} .dw-shortcut-mod-btn.is-active`)}?.textContent.trim()==='Win' && Boolean(${query(keySelect)})`);
  const editorHeightIdle = await js(p=>Math.round(document.querySelector(p).getBoundingClientRect().height),panel);
  // Esc closes the main-key listbox without closing the shortcut editor.
  await pointerOn(keySelect);
  await wait(query(keyOptions));
  await press('Escape');
  await wait(`!${query(keyOptions)} && Boolean(${query(panel)})`);
  await pointerOn(keySelect);
  await wait(query(keyOptions));
  await pointerByText(keyOptions,'Space（空格）');
  await pending(check,'Win+Space');
  const editorHeightChecking = await js(p=>Math.round(document.querySelector(p).getBoundingClientRect().height),panel);
  await settle(check,'Win+Space','occupied');
  await status(occupied);
  await wait(saveBlocked);
  // Status pill sits inside the top header above the input bar, with no retry button and zero height jump.
  const placement = await js(p=>{
    const ed = document.querySelector(p);
    const head = ed.querySelector('.dw-shortcut-editor-head');
    const bar = ed.querySelector('.dw-shortcut-editor-bar');
    const fb = ed.querySelector('.dw-shortcut-feedback');
    return {
      inHeader: Boolean(head && fb && head.contains(fb)),
      aboveBar: Boolean(fb && bar && fb.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1),
      hasRetryBtn: ed.innerText.includes('重试检测'),
      hasOldFooterCopy: ed.innerText.includes('会直接截获按键') || ed.innerText.includes('点选组合不会触发其他窗口'),
      editorHeight: Math.round(ed.getBoundingClientRect().height),
    };
  },panel);
  assert.deepEqual(placement,{inHeader:true,aboveBar:true,hasRetryBtn:false,hasOldFooterCopy:false,editorHeight:editorHeightIdle},
    'status pill must stay in editor header above action bar with zero height shift and no retry button');
  assert.equal(editorHeightChecking,editorHeightIdle,'checking state must not change editor height');
  // An occupied picker candidate must not remain in the recorder or block the next keystroke.
  await button('按键录入');
  await wait(focused);
  await preview('');
  assert.equal(await evaluate(hasText(panel,occupied)),false);
  await stroke('g',2);
  await pending(check,'Ctrl+G');
  await button('点选组合');
  await wait(query(keySelect));
  await button('按键录入');
  await wait(focused);
  await preview('');
  await settle(check,'Ctrl+G','occupied');
  await paint();
  assert.equal(await evaluate(hasText(panel,occupied)),false,'a discarded probe must not restore the occupied state');
  await stroke('k',3);
  await preview('Ctrl+Alt+K');
  await pending(check,'Ctrl+Alt+K');
  await settle(check,'Ctrl+Alt+K','available');
  await status(available);
  await button('点选组合');
  await wait(`${query(keySelect)}?.textContent.trim()==='K'`);
  await js(c=>audit.defer.delete(c),check);
  await wait(`!${saveBlocked}`);
  await button('保存');
  await wait(`!${query(panel)} && audit.floating.shortcut==='Ctrl+Alt+K'`);
  await displayed('Ctrl+Alt+K');
  await pointerOn(resetBtn);
  await wait(`audit.floating.shortcut==='Ctrl+Alt+D'`);
  await displayed('Ctrl+Alt+D');

  // The consistency suite starts at the app's 960×640 minimum. Use a long chord to exercise wrapping.
  const openSection = async (sec) => {
    await js((s) => document.querySelector(`.dw-settings-nav-item[data-settings-section="${s}"]`)?.click(), sec);
    await wait(`document.querySelector('.dw-settings-nav-item[data-settings-section="${sec}"].is-active')`);
  };
  const themeButtons = '.dw-theme-seg button';
  await openSection('appearance');
  await wait(query(themeButtons));
  const originalTheme = await js(s=>document.querySelector(`${s}[aria-pressed=true]`).textContent.trim(),themeButtons);
  for (const [theme,label] of [['light','浅色'],['dark','暗色']]) {
    await openSection('appearance');
    await wait(query(themeButtons));
    await byText(themeButtons,label);
    await wait(`document.documentElement.dataset.theme===${JSON.stringify(theme)} && document.querySelector('${themeButtons}[aria-pressed=true]')?.textContent.trim()===${JSON.stringify(label)}`);
    await openSection('floating');
    await wait(query(row));
    await open();
    await stroke('F11',15);
    await preview(normalized);
    await status(available);
    const geometry = await js((r,p,tr,sw,i)=>{
      const row = document.querySelector(r), panel = document.querySelector(p), input = document.querySelector(i);
      const controls = [document.querySelector(tr),document.querySelector(sw),input,...panel.querySelectorAll('button')];
      const rects = controls.map(el=>el.getBoundingClientRect());
      const outer = row.getBoundingClientRect(), editor = panel.getBoundingClientRect();
      const inside = (a,b) => a.width > 0 && a.height > 0 && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
      const overlaps = (a,b) => Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 && Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1;
      const x = (rects[2].left+rects[2].right)/2, y = (rects[2].top+rects[2].bottom)/2;
      const keycaps = [...panel.querySelectorAll('.dw-shortcut-keycap')].map(el=>el.textContent.trim()).join('+');
      return {
        width: innerWidth,
        keycaps,
        inRow: outer.left >= -1 && outer.right <= innerWidth + 1 && rects.every(rect=>inside(rect,outer)),
        inEditor: inside(editor,outer) && rects.slice(2).every(rect=>inside(rect,editor)),
        noOverlap: rects.every((a,index)=>rects.slice(index+1).every(b=>!overlaps(a,b))),
        noHorizontalOverflow: [row,panel].every(el=>el.scrollWidth <= el.clientWidth + 1),
        focusedAndVisible: document.activeElement === input && document.elementFromPoint(x,y) === input,
      };
    },row,panel,trigger,toggle,input);
    assert.deepEqual(geometry,{width:960,keycaps:normalized,inRow:true,inEditor:true,noOverlap:true,noHorizontalOverflow:true,focusedAndVisible:true},`${theme} shortcut controls must fit and be usable at minimum width`);
    await button('点选组合');
    await wait(query(keySelect));
    const pickGeometry = await js((r,p,tr,sw)=>{
      const row = document.querySelector(r), panel = document.querySelector(p);
      const controls = [document.querySelector(tr),document.querySelector(sw),...panel.querySelectorAll('button')];
      const rects = controls.map(el=>el.getBoundingClientRect());
      const outer = row.getBoundingClientRect(), editor = panel.getBoundingClientRect();
      const inside = (a,b) => a.width > 0 && a.height > 0 && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
      const overlaps = (a,b) => Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 && Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1;
      return {
        width: innerWidth,
        inRow: outer.left >= -1 && outer.right <= innerWidth + 1 && rects.every(rect=>inside(rect,outer)),
        inEditor: inside(editor,outer) && rects.slice(2).every(rect=>inside(rect,editor)),
        noOverlap: rects.every((a,index)=>rects.slice(index+1).every(b=>!overlaps(a,b))),
        noHorizontalOverflow: [row,panel].every(el=>el.scrollWidth <= el.clientWidth + 1),
      };
    },row,panel,trigger,toggle);
    assert.deepEqual(pickGeometry,{width:960,inRow:true,inEditor:true,noOverlap:true,noHorizontalOverflow:true},`${theme} click-composer controls must fit cleanly at minimum width`);
    await press('Escape');
    await closed();
  }
  await openSection('appearance');
  await wait(query(themeButtons));
  await byText(themeButtons,originalTheme);
  await wait(`document.querySelector('${themeButtons}[aria-pressed=true]')?.textContent.trim()===${JSON.stringify(originalTheme)}`);
  await openSection('floating');
  await wait(query(row));
  assert.deepEqual(await calls(set),[{shortcut:'Ctrl+H'},{shortcut:'Ctrl+J'},{shortcut:'Ctrl+Alt+D'},{shortcut:''},{shortcut:'Ctrl+Alt+D'},{shortcut:'Ctrl+Alt+K'},{shortcut:'Ctrl+Alt+D'}]);
  log('FLOATING_SHORTCUT',{keyboard:true,imeCtrlSpace:true,occupiedPickerToRecorder:true,tabAndEscape:true,staleAndCancelledProbes:true,checkRetry:true,registrationRace:true,duplicateSaveBlocked:true,defaultAndClose:true,interceptHintAndClickCompose:true,minWidthBothThemes:true});
}

async function run() {
  const {createServer} = await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
  const vite = await createServer({configFile:false,cacheDir:path.join(dir,'vite'),esbuild:{jsx:'automatic'},optimizeDeps:{entries:['index.html']},plugins:[{name:'interaction-fixture',transformIndexHtml:{order:'pre',handler(html){return html.replace('<head>',`<head><script>(${fixture})(${JSON.stringify(mode)})</script>`);}}}],server:{host:'127.0.0.1',port:0,watch:null}});
  let chrome, ws;
  try {
    await vite.listen();
    const port = vite.httpServer.address().port;
    chrome = spawn(browser,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--window-size=1280,800','about:blank'],{stdio:'ignore'});
    for(let i=0;i<100&&!fs.existsSync(path.join(profile,'DevToolsActivePort'));i++) await pause(50);
    const debugPort = fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];
    const target = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(t=>t.type==='page');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done,fail)=>{ws.onopen=done;ws.onerror=fail;});
    let seq=0;const pending=new Map();const errors=[];
    ws.onmessage=e=>{const x=JSON.parse(e.data);if(x.method==='Runtime.exceptionThrown')errors.push(x.params.exceptionDetails);if(pending.has(x.id)){const [done,fail]=pending.get(x.id);pending.delete(x.id);x.error?fail(x.error):done(x.result);}};
    const rpc=(method,params={})=>new Promise((done,fail)=>{const id=++seq;pending.set(id,[done,fail]);ws.send(JSON.stringify({id,method,params}));});
    const evaluate=async expression=>{const r=await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
    const js=(fn,...args)=>evaluate(`(${fn})(${args.map(x=>JSON.stringify(x)).join(',')})`);
    const wait=async expression=>{for(let i=0;i<150;i++){if(await evaluate(`Boolean(${expression})`))return;await pause(40);}throw Error(`Wait timed out: ${expression}\n${JSON.stringify(errors)}\n${await evaluate('document.body.innerText.slice(0,1000)')}`);};
    const click=selector=>js(s=>document.querySelector(s).click(),selector);
    const press=async (key,mods=0)=>{const code=key.length===1?'Key'+key.toUpperCase():key;const v={Escape:27,Tab:9,Enter:13,Backspace:8,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,a:65,n:78}[key];await rpc('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:v,modifiers:mods,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});await rpc('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:v,modifiers:mods});};
    const type=s=>rpc('Input.insertText',{text:s});
    const trace=()=>evaluate('audit.calls.map(x=>x.cmd)');
    const log=(name,data)=>console.log(name,JSON.stringify(data));
    await rpc('Runtime.enable');
    await rpc('Page.enable');
    await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
    if (mode === 'subtasks') await rpc('Emulation.setTimezoneOverride',{timezoneId:'Asia/Shanghai'});
    await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/`});
    await wait('window.audit?.calls.some(x=>x.cmd==="list_recurring_occurrences_range") && document.querySelector(".dw-workbench")');
    const day = await evaluate('audit.snap.tasks[0].date');
    const open=async title=>{await press('n',2);await wait('document.activeElement?.placeholder?.includes("标题")');await type(title);await wait(`document.activeElement.value === ${JSON.stringify(title)}`);};
    const writes=async cmd=>(await trace()).filter(x=>x===cmd).length;
    const byText=(selector,label)=>js((s,l)=>[...document.querySelectorAll(s)].find(b=>b.textContent.trim()===l).click(),selector,label);
    const pointerByText=async (selector,label)=>{
      const {x,y}=await js((s,l)=>{const el=[...document.querySelectorAll(s)].find(b=>b.textContent.trim()===l);el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};},selector,label);
      await rpc('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
      await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
    };
    const fault=(cmd,enabled)=>js((c,v)=>v?audit.fail.add(c):audit.fail.delete(c),cmd,enabled);
    const defer=cmd=>js(c=>audit.defer.add(c),cmd);
    const release=cmd=>js(c=>{audit.defer.delete(c);const [request]=audit.pending.splice(audit.pending.findIndex(p=>p.cmd===c),1);request.resolve();},cmd);
    const retryTwice=selector=>js(s=>{const form=document.querySelector(s);form.requestSubmit();form.requestSubmit();},selector);
    const count=selector=>js(s=>document.querySelectorAll(s).length,selector);
    if (mode === 'backup') {
      const section = '#dw-settings-section-data';
      const read = () => byText(`${section} button`, '选择备份文件');
      const exportFile = () => byText(`${section} button`, '导出备份');
      const confirm = () => byText('dialog[open] button', '备份本机并替换');
      await click('button[aria-label="设置"]');
      await click('.dw-settings-nav-item[data-settings-section="data"]');
      await wait('document.querySelector(\'.dw-settings-dot-btn[data-settings-dot="data"].is-active\')');
      const cloud = '.dw-sync-dialog[open]';
      const shot = async name => {
        if (process.env.DAYWEAVE_SYNC_SCREENSHOTS === '1') {
          const {data}=await rpc('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(dir, 'sync-'+name+'.png'),Buffer.from(data,'base64'));
        }
      };
      // Toggle dual-lock explainer before opening wizard
      await pointerByText('.dw-sync-card button','密码与网盘账号有什么区别？');
      await wait('document.querySelector(".dw-sync-explainer")');
      await pointerByText('.dw-sync-card button','收起原理说明');
      await wait('!document.querySelector(".dw-sync-explainer")');

      const fillStep1 = (sel, provider) => js((sel, provider) => {
        const set = (id, val) => {
          const input = document.querySelector(`${sel} ${id}`);
          if (!input) return;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, val);
          input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        if (provider === 'WebDAV') {
          set('#dw-sync-endpoint', 'https://dav.example.com/dav/');
          set('#dw-sync-user', 'alex@example.com');
          set('#dw-sync-secret', 'app-pass-fixture');
        } else if (provider === 'Gitee') {
          set('#dw-sync-repo', 'owner/vault');
          set('#dw-sync-branch', 'main');
          set('#dw-sync-secret', 'token-fixture');
        }
      }, sel, provider);

      for (const name of ['WebDAV','S3','GitHub','Gitee']) {
        await pointerByText('.dw-sync-provider-name',name);
        await wait(`document.querySelector('${cloud}')?.textContent.includes('连接 ${name}')`);
        assert.ok(await js(sel=>{const d=document.querySelector(sel);const r=d.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight && d.scrollWidth<=d.clientWidth+1;},cloud));
        if (name === 'WebDAV') {
          await shot('setup');
          const surface = theme=>js(async (theme,sel)=>{
            document.documentElement.dataset.theme=theme;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            return getComputedStyle(document.querySelector(sel)).backgroundColor;
          },theme,cloud);
          const light=await surface('light');
          assert.notEqual(await surface('dark'),light);
          await shot('setup-dark');
          await surface('light');
          // Test Step 1 -> Step 2 (New Space branch) -> Step 3 (Recovery Key + Copy)
          await js(() => { audit.cloudNewSpace = true; });
          await fillStep1(cloud, 'WebDAV');
          await pointerByText(cloud+' button','下一步：检查连接');
          await wait(`document.querySelector('${cloud} #dw-sync-pass-confirm')`);
          await js(sel => {
            const set = (id, val) => {
              const input = document.querySelector(`${sel} ${id}`);
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, val);
              input.dispatchEvent(new Event('input',{bubbles:true}));
            };
            set('#dw-sync-pass', 'Dayweave2026!Safe');
            set('#dw-sync-pass-confirm', 'Mismatch123');
          }, cloud);
          await pointerByText(cloud+' button','下一步：生成恢复密钥');
          await wait(`document.querySelector('${cloud} .dw-sync-field-err')?.textContent.includes('不一致')`);
          await js(sel => {
            const input = document.querySelector(`${sel} #dw-sync-pass-confirm`);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, 'Dayweave2026!Safe');
            input.dispatchEvent(new Event('input',{bubbles:true}));
          }, cloud);
          await pointerByText(cloud+' button','下一步：生成恢复密钥');
          await wait(`document.querySelector('${cloud} .dw-sync-key')?.textContent.includes('dwk_mockRecoveryKey')`);
          assert.equal(await js(sel => document.querySelector(`${sel} [type=submit]`).disabled, cloud), true);
          await pointerByText(cloud+' button','一键复制恢复密钥');
          await wait(`document.querySelector('${cloud}')?.textContent.includes('已复制到剪贴板')`);
          await pointerByText(cloud+' button','保存为 .txt 文件');
          await wait(`document.querySelector('${cloud}')?.textContent.includes('已保存文件')`);
          await js(() => { audit.cloudNewSpace = false; });
        }
        if (name === 'Gitee') {
          await fillStep1(cloud, 'Gitee');
          await pointerByText(cloud+' button','下一步：检查连接');
          await wait(`document.querySelector('${cloud} #dw-sync-pass') && !document.querySelector('${cloud} #dw-sync-pass-confirm')`);
          await js(sel => {
            const input = document.querySelector(`${sel} #dw-sync-pass`);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, 'sample-fixture-pass');
            input.dispatchEvent(new Event('input',{bubbles:true}));
          }, cloud);
          await pointerByText(cloud+' button','预览同步');
          await wait(`document.querySelector('${cloud} .dw-sync-counts')?.textContent.includes('100')`);
          await pointerByText(cloud+' summary','查看合并明细（1）');
          await wait(`document.querySelector('${cloud} details[open]')?.textContent.includes('产品评审会议')`);
          await pointerByText(cloud+' .dw-sync-option-title','以本机为准');
          await wait(`document.querySelector('${cloud} [type=submit]').disabled`);
          await shot('preview');
          // Also verify brand-new device (emptyLocal: true) Step 3 experience
          await pointerByText(cloud+' button','上一步');
          await js(() => { audit.cloudEmptyLocal = true; });
          await pointerByText(cloud+' button','预览同步');
          await wait(`document.querySelector('${cloud}')?.textContent.includes('检测到这是一台全新设备')`);
          assert.equal(await js(sel => document.querySelector(`${sel} [role=alert]`), cloud), null);
          assert.equal(await js(sel => document.querySelector(`${sel} [type=submit]`).disabled, cloud), false);
          await pointerByText(cloud+' .dw-sync-option-title','以本机为准');
          await wait(`document.querySelector('${cloud} [role=alert]')?.textContent.includes('清空云端')`);
          assert.equal(await js(sel => document.querySelector(`${sel} [type=submit]`).disabled, cloud), true);
          await js(() => { audit.cloudEmptyLocal = false; });
        }
        await press('Escape');
        await wait('!document.querySelector("dialog[open]")');
      }
      assert.equal(await writes('sync_confirm'),0);
      // Test file-first safe snapshot unlock dialog (without restoring)
      await pointerByText(`${section} button`,'选择加密快照');
      await wait(`document.querySelector('${cloud}')?.textContent.includes('同步前-20261001-090000.dw-safe')`);
      await press('Escape');
      await wait('!document.querySelector("dialog[open]")');

      // Test dedicated Refresh Access modal when error + pending
      await js(()=>{
        audit.cloud={auto:true,pending:2,error:'访问令牌已过期',config:{provider:'github',deviceName:'办公室电脑',prefix:'Dayweave',repo:'owner/vault',branch:'main'},conflicts:[]};
        audit.emit('sync-updated',null);
      });
      await wait('document.querySelector(".dw-titlebar .dw-sync-status-pill.is-error")');
      await pointerByText('.dw-sync-card button','更新授权（保留待传 2 项）');
      await wait(`document.querySelector('${cloud}')?.textContent.includes('更新 GitHub 授权与设备名')`);
      await press('Escape');
      await wait('!document.querySelector("dialog[open]")');

      await js(()=>{
        const row=start=>({title:'产品评审会议',schedule:{mode:'timeline',date:'2026-10-01',start_min:start,duration:60}});
        audit.cloud={auto:true,pending:0,config:{provider:'webdav',deviceName:'办公室电脑',prefix:'Dayweave',endpoint:'https://dav.example.com'},
          conflicts:[{key:'tasks:audit-task',fields:['schedule'],base:row(600),versions:[
            {id:'one',name:'办公室电脑',at:'2026-10-01T09:12:00+08:00',value:row(660)},
            {id:'two',name:'家里电脑',at:'2026-10-01T09:25:00+08:00',value:row(840)}]}]};
        audit.emit('sync-updated',null);
      });
      await wait('document.querySelector(".dw-sync-toast")');
      await pointerByText('.dw-sync-toast button','查看详情');
      await wait(`document.querySelector('${cloud}')?.textContent.includes('14:00')`);
      assert.ok(await evaluate(`document.querySelector('${cloud}').textContent.includes('两个新时间都不会单独提醒')`));
      await pointerByText(cloud+' button','稍后处理');
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await writes('sync_resolve'),0);
      await click('.dw-titlebar .dw-sync-flag');
      await wait(`document.querySelectorAll('${cloud} input[type=radio]').length===2`);
      await click('.dw-sync-choice:nth-of-type(2) input');
      await shot('conflict');
      await pointerByText(cloud+' button','确认并继续');
      await wait('!document.querySelector(".dw-sync-flag,dialog[open]")');
      assert.deepEqual(await evaluate('audit.calls.findLast(c=>c.cmd==="sync_resolve").args'),{key:'tasks:audit-task',choice:'two',versions:['one','two'],custom:null});
      console.log('CLOUD_SYNC',JSON.stringify({providers:4,newSpaceWizard:true,previewReadOnly:true,overwriteGuard:true,refreshAccessModal:true,safeFileFirst:true,deferConflict:true,resolve:true}));
      const timer = status => js(status => {
        audit.pomodoro.status = status;
        audit.pomodoro.revision++;
        audit.emit('pomodoro:state-updated', structuredClone(audit.pomodoro));
      }, status);
      for (const status of ['running','paused','grace','flow']) {
        await timer(status);
        await wait(`document.querySelector('${section} button[aria-describedby]').disabled && document.querySelector('#dw-data-restore-help').textContent.includes("结束当前计时")`);
      }
      await timer('idle');
      await wait(`!document.querySelector('${section} button[aria-describedby]').disabled`);
      await js(() => { audit.cancelPicker = true; });
      await read();
      await wait(`!document.querySelector('${section} button[aria-describedby]').disabled`);
      assert.equal(await count('dialog[open]'), 0);
      assert.equal(await writes('restore_workspace_backup'), 0);
      await js(() => { audit.cancelPicker = false; });
      await fault('preview_workspace_backup',true);
      await read();
      await wait(`document.querySelector('${section} [role=alert]')?.textContent.includes('无法打开备份')`);
      assert.equal(await writes('restore_workspace_backup'), 0);
      await fault('preview_workspace_backup',false);
      await exportFile();
      await wait(`!document.querySelector('${section} button[aria-describedby]').disabled`);
      assert.equal(await count(`${section} [role=status]`), 0);
      await js(() => { audit.exportPath = 'C:/fake/今序导出.dayweave-backup'; });
      await exportFile();
      await wait(`document.querySelector('${section} [role=status]')?.textContent.includes('备份已导出')`);

      const colors = [];
      for (const theme of ['light', 'dark']) {
        await js(t => { audit.snap.settings['ui.theme_mode'] = t; audit.emit('workspace-updated', null); }, theme);
        await wait(`document.documentElement.dataset.theme === '${theme}'`);
        await read();
        await wait('document.querySelector("dialog[open]")?.textContent.includes("任务 4 项")');
        assert.equal(await evaluate('document.activeElement.textContent.trim()'), '取消');
        const geo = await js(sel => {
          const d = document.querySelector('dialog[open]');
          const box = d.getBoundingClientRect();
          const card = document.querySelector(sel);
          return { fits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
            && d.scrollWidth <= d.clientWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
            color: getComputedStyle(d).backgroundColor };
        }, section);
        assert.ok(geo.fits, `${theme} backup preview must fit at 960×640`);
        colors.push(geo.color);
        await press('Escape');
        await wait('!document.querySelector("dialog[open]")');
        await wait(`document.activeElement === document.querySelector('${section} button[aria-describedby]')`);
        await wait(`audit.calls.filter(x=>x.cmd==='cancel_workspace_restore').length >= ${colors.length}`);
      }
      assert.notEqual(colors[0], colors[1], 'preview must follow the active theme');
      assert.equal(await writes('restore_workspace_backup'), 0, 'preview and cancel must not restore');
      assert.equal(await writes('cancel_workspace_restore'), 2);

      await fault('restore_workspace_backup',true);
      await read();
      await wait('document.querySelector("dialog[open]")');
      await confirm();
      await wait(`document.querySelector('${section} [role=alert]')?.textContent.includes('当前数据未替换')`);
      assert.equal(await evaluate('audit.snap.tasks[0].id'), 'audit-task');
      await fault('restore_workspace_backup',false);
      await read();
      await wait('document.querySelector("dialog[open]")');
      await timer('paused');
      await wait('document.querySelector("dialog[open] .dw-btn-danger-outline").disabled');
      await timer('idle');
      await wait('!document.querySelector("dialog[open] .dw-btn-danger-outline").disabled');
      await defer('restore_workspace_backup');
      await confirm();
      await wait('document.querySelector("dialog[open]").getAttribute("aria-busy") === "true"');
      await press('Escape');
      assert.equal(await count('dialog[open] button:disabled'), 2);
      await release('restore_workspace_backup');
      await wait(`document.querySelector('${section} [role=status]')?.textContent.includes('恢复前.dayweave-backup')`);
      await byText(`${section} button`, '打开文件位置');
      assert.equal(await evaluate('audit.calls.findLast(x=>x.cmd==="reveal_exported_file").args.path'), 'C:/fake/backups/恢复前.dayweave-backup');
      await click('button[aria-label="全部任务管理"]');
      await wait('document.body.innerText.includes("备份恢复后的任务")');
      assert.ok(!await evaluate('document.body.innerText.includes("Audit initial")'));
      log('OFFLINE_BACKUP', {timerGuard:true,minWindowBothThemes:true, cancelDoesNotRestore:true, errorDoesNotReplace:true, busyProtectsDialog:true, restoredWorkspaceRefreshes:true});

      await js(() => {
        audit.snap.notes = [{id:'original',title:'原文',content:'第一段',tagId:'',groupId:'',pinned:false,
          linkedDate:'',createdAt:'2026-10-01T00:00:00.000Z',updatedAt:'2026-10-01T00:00:00.000Z'}];
        audit.emit('workspace-updated', null);
      });
      await click('button[aria-label="便签"]');
      const title = 'input[aria-label="便签标题"]';
      await wait(`document.querySelector('${title}')?.value === "原文"`);
      await defer('update_note');
      await js(s => { const input = document.querySelector(s); input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, title);
      await type('甲');
      await wait('audit.pending.some(p=>p.cmd==="update_note")');
      await type('乙');
      await release('update_note');
      await wait('audit.snap.notes[0].title === "原文甲乙"');
      assert.equal(await evaluate('audit.snap.notes.length'), 1, 'queued edits must use our preceding save version');
      await defer('update_note');
      await type('丙');
      await wait('audit.pending.some(p=>p.cmd==="update_note")');
      await js(() => {
        const original = audit.snap.notes[0];
        original.content += '\n\n外部追加';
        original.updatedAt = '2026-10-01T00:01:00.000Z';
        audit.emit('workspace-updated', null);
      });
      await release('update_note');
      await wait(`document.querySelector('${title}')?.value === "原文甲乙丙（冲突副本）"`);
      assert.deepEqual(await evaluate('audit.snap.notes.map(n=>n.content)'), ['第一段','第一段\n\n外部追加']);
      assert.equal(await writes('update_note'), 3);
      log('NOTE_CONFLICT', {queuedEdits:true, bothVersionsPreserved:true});
    }
    if (mode === 'overdue') {
      const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
      const trigger = '.dw-overdue-trigger', pop = '.dw-overdue-popover', action = 'update_task_schedules';
      const step = label => pointerByText('.dw-day-header .dw-overdue-trigger',label);
      const txt = (s,label) => wait(`${query(s)}?.textContent.includes(${JSON.stringify(label)})`);
      const toast = label => txt('.dw-toast', label);
      const openOverdue = async (n=4) => {
        await txt(trigger,`逾期 ${n}`);
        await step(`逾期 ${n}`);
        await wait(`${query(pop)} && document.activeElement.classList.contains('dw-overdue-close')`);
        await pause(170);
      };
      const row = (id,label) => pointerByText(`${pop} [data-task-id=${id}] button`,label);
      const getTask = id => js(id=>audit.snap.tasks.find(t=>t.id===id),id);
      const batch = () => pointerByText(`${pop} footer button`,'全部排到今天');
      const clickDate = d => click(`.dw-minical-cell[data-date="${d}"]`);
      const arrows = () => evaluate(`JSON.stringify([...document.querySelectorAll('.dw-day-header .dw-step-icon-btn')].map(e=>e.getBoundingClientRect().toJSON()))`);
      const buttonRect = () => evaluate(`${query(trigger)}.getBoundingClientRect().toJSON()`);
      const undo = async () => {await press('z',2);await toast('已撤销逾期任务操作');};
      for (const [width,height] of [[960,640],[1280,800]]) {
        await rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        for (const theme of ['light','dark']) {
          await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
          await wait(`document.documentElement.dataset.theme === '${theme}'`);
          await openOverdue();
          const geometry = await evaluate(`(() => {const p=${query(pop)}, b=${query(trigger)}, dot=b.querySelector('i'), w=p.getBoundingClientRect(); return {left:w.left,top:w.top,width:w.width,height:b.offsetHeight,right:w.right,bottom:w.bottom,dot:dot.offsetWidth,border:getComputedStyle(p).borderTopWidth,clr:getComputedStyle(p).backgroundColor,row:p.querySelector('.dw-overdue-row').scrollWidth <= p.querySelector('.dw-overdue-row').clientWidth};})()`);
          assert.ok(geometry.width > 0 && geometry.left >= 0 && geometry.top >= 0 && geometry.right <= width && geometry.bottom <= height, JSON.stringify(geometry)); assert.equal(geometry.height,28); assert.equal(geometry.dot,6); assert.equal(geometry.border,'1px');
          const oklchMatch = geometry.clr.match(/^oklch\(([0-9.]+)/);
          if (oklchMatch) {
            const lightness = Number(oklchMatch[1]);
            assert.ok(theme === 'dark' ? lightness <= 0.28 : lightness >= 0.94, `Unexpected ${theme} popover surface: ${geometry.clr}`);
          } else {
            assert.match(geometry.clr, theme === 'dark' ? /36, 36, 38/ : /255, 255, 255/);
          }
          assert.ok(geometry.right<=width && geometry.bottom<=height && geometry.row, JSON.stringify(geometry));
          assert.equal(await count(`${pop} .dw-overdue-row`),4);
          await txt(`${pop} section`, '昨天');
          await txt(`${pop} section + section`, '更早');
          await press('Escape');
          await wait(`!${query(pop)} && document.activeElement === ${query(trigger)}`);
          const before = await arrows(), b = await buttonRect();
          await openOverdue();
          await click('.dw-day-header button[aria-label="后一天"]');
          await txt(trigger,'回到今天');
          await wait(`!${query(pop)} && ${query(trigger)}.getAttribute('aria-description').includes('另有 4 项逾期未完')`);
          assert.equal(await arrows(),before);
          assert.deepEqual(await buttonRect(),b);
          await step('回到今天');
          await txt(trigger,'逾期 4');
          assert.equal(await arrows(),before);
        }
      }
      await openOverdue();
      await clickDate('2026-09-30');
      await txt(trigger,'回到今天');
      await wait(`!${query(pop)}`);
      await step('回到今天');
      assert.equal(await writes(action),0);
      await openOverdue();
      await txt(`${pop} [data-task-id=timed] .dw-overdue-meta`,'空档 10:15');
      await fault(action,true);
      await row('timed','排到今天');
      await toast('处理逾期任务失败');
      assert.equal((await getTask('timed')).date,'2026-09-30');
      await wait(`!${query(`${pop} [data-task-id=timed] .dw-weave-btn`)}.disabled`);
      await fault(action,false);
      await defer(action);
      await row('timed','排到今天');
      await wait(`audit.pending.some(p=>p.cmd==='${action}')`);
      const rowButtons = `${pop} [data-task-id=timed] button`;
      assert.ok(await count(rowButtons) >= 3);
      assert.equal(await count(`${rowButtons}:enabled`), 0);
      assert.equal(await writes(action),2);
      await release(action);
      await toast('今日 10:15–10:45');
      await wait(`${query(trigger)}.textContent.includes('3') && !${query(`${pop} [data-task-id=timed]`)}`);
      const timed = await getTask('timed');
      assert.equal(timed.startMin,615); assert.equal(timed.date,day); assert.equal(timed.note,'原备注');
      assert.equal(timed.subtasks[0].completedAt,'2026-09-29T11:00:00+08:00');
      await wait(query('.dw-event-block.is-just-woven'));
      await undo();
      assert.equal((await getTask('timed')).date,'2026-09-30');
      await row('multi','延至今日');
      await toast('延至今日');
      const multi = await getTask('multi');
      assert.deepEqual([multi.dateStart,multi.dateEnd,multi.subtasks[1].schedule.date],['2026-09-28',day,'2026-09-28']);
      await undo();
      await row('all-day','待安排');
      await toast('移回待安排');
      assert.equal((await getTask('all-day')).mode,'pool');
      await undo();
      await row('timed','完成');
      await toast('保留原日期');
      assert.equal((await getTask('timed')).date,'2026-09-30');
      assert.equal((await getTask('timed')).done,true);
      await undo();
      assert.equal((await getTask('timed')).done,false);
      await batch();
      await toast('4 项逾期任务');
      await wait(`!${query(pop)} && !${query(trigger)} && document.activeElement.getAttribute('aria-label')==='前一天'`);
      const changes = await evaluate(`audit.calls.findLast(x=>x.cmd==='${action}').args.changes`);
      assert.equal(changes.length,4);
      assert.deepEqual(changes.filter(t=>t.schedule.mode==='timeline').map(t=>t.schedule.startMin),[615,645]);
      await undo();
      await txt(trigger,'逾期 4');
      assert.ok(await evaluate('audit.snap.tasks.every((task,i)=>JSON.stringify({...task,updatedAt:""})===JSON.stringify({...audit.initial[i],updatedAt:""}))'));
      await openOverdue();
      await row('all-day','排到今天');
      await toast('今日全天');
      await wait(query('.dw-allday-chip.is-overdue-carried'));
      await evaluate('audit.snap.tasks.find(t=>t.id==="all-day").updatedAt="external-edit"');
      await press('z',2);
      await toast('撤销失败');
      assert.equal((await getTask('all-day')).date,day);
      for (const scenario of ['packed','protected','many']) {
        await deskOverdue(scenario);
        await openOverdue({packed:4,protected:5,many:28}[scenario]);
        if (scenario === 'many') {
          assert.ok(await evaluate(`(() => {const el=${query(`${pop} .dw-overdue-list`)}; return el.scrollHeight > el.clientHeight && ${query(`${pop} footer`)}.getBoundingClientRect().bottom <= innerHeight;})()`));
        } else {
          const id = scenario === 'packed' ? 'timed' : 'protected';
          await wait(`${query(`${pop} [data-task-id=${id}] .dw-weave-btn`)}.disabled && ${query(`${pop} footer button`)}.disabled`);
          await txt(`${pop} [data-task-id=${id}] .dw-overdue-meta`, scenario === 'packed' ? '空档' : '子任务');
        }
        assert.equal(await writes(action),0);
      }
      assert.equal(errors.length,0,JSON.stringify(errors));
      log('OVERDUE_ROLLOVER',{sameSlotBothSizesAndThemes:true,escAndDateSwitch:true,gapsAndChildProtection:true,failureAndBusy:true,singleAndAtomicBatchUndo:true,staleUndo:true,scrolling:true});
      return;

      async function deskOverdue(scenario) {
        await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
        await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?${scenario}`});
        await wait(`location.search === '?${scenario}' && window.audit?.calls.some(x=>x.cmd==='list_recurring_occurrences_range') && ${query(trigger)}`);
      }
    }

    if (mode === 'updates') {
      const area = '.dw-app-update';
      const status = text => wait(`document.querySelector('${area} [role=status]')?.textContent.includes(${JSON.stringify(text)})`);
      const button = label => pointerByText(`${area} button`,label);
      const settings = async () => {
        await click('button[aria-label="设置"]');
        await wait('document.querySelector(\'.dw-settings-nav-item[data-settings-section="about"]\')');
        await click('.dw-settings-nav-item[data-settings-section="about"]');
        await wait(`document.querySelector('${area}')`);
      };
      const modeControl = `${area} [role=combobox][aria-label="更新方式"]`;
      const calls = cmd => js(c=>audit.calls.filter(x=>x.cmd===c).map(x=>x.args),cmd);
      const updateArgs = {version:'0.2.12'};
      await wait('document.querySelector(".dw-toast")?.textContent.includes("新版本 0.2.12 已下载")');
      assert.equal(await evaluate('audit.snap.settings["ui.app_update.source"]'), 'gitee');
      assert.deepEqual(await calls('check_app_update'), [{}]);
      assert.deepEqual(await calls('download_app_update'), [updateArgs]);
      assert.equal(await writes('install_app_update'),0);
      await settings();
      await status('已通过签名校验');
      assert.equal(await count(`${area} [role=combobox]`), 1);
      assert.doesNotMatch(await js(s=>document.querySelector(s).textContent,area), /更新源|Gitee|GitHub/);
      const aboutText = await evaluate('document.querySelector(".dw-about-card")?.textContent ?? ""');
      assert.ok(!aboutText.includes('语言与时区') && !aboutText.includes('隐私原则'), `removed metadata should stay absent: ${aboutText}`);
      await pointerByText('.dw-about-card button','在 GitHub 查看');
      assert.deepEqual(await calls('plugin:opener|open_url'), [{url:'https://github.com/haoyz629/dayweave'}]);
      await js(s=>document.querySelector(s).scrollIntoView({block:'center'}),modeControl);
      await click(modeControl);
      await pointerByText('[role=listbox][aria-label="更新方式"] [role=option]','手动更新');
      await wait('audit.snap.settings["ui.app_update.auto_check"] === "false"');
      assert.deepEqual(await calls('set_ui_setting'), [{key:'ui.app_update.auto_check',value:'false'}]);
      assert.equal(await evaluate('audit.snap.settings["ui.app_update.source"]'), 'gitee');
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?manual-current`});
      await wait('location.search === "?manual-current" && document.querySelector(".dw-workbench")');
      await settings();
      await wait(`document.querySelector('${modeControl}')?.textContent.trim()==='手动更新'`);
      await status('已是最新版本');
      assert.deepEqual(await calls('check_app_update'), [{}]);
      assert.deepEqual(await calls('download_app_update'), []);
      await fault('check_app_update',true);
      await button('检查更新');
      await status('injected');
      assert.deepEqual(await calls('check_app_update'), [{},{}]);
      await fault('check_app_update',false);
      await button('检查更新');
      await status('已是最新版本');
      await js(()=>{audit.availableVersion='0.2.12';});
      await button('检查更新');
      await status('发现新版本 0.2.12');
      assert.equal(await writes('download_app_update'),0);
      await fault('download_app_update',true);
      await button('下载更新');
      await status('injected');
      assert.equal(await writes('install_app_update'),0);
      await fault('download_app_update',false);
      await button('检查更新');
      await status('发现新版本 0.2.12');
      assert.deepEqual(await calls('check_app_update'), Array(5).fill({}));
      await defer('download_app_update');
      await button('下载更新');
      await status('正在下载并校验');
      assert.ok(await evaluate(`document.querySelector('${modeControl}').disabled`));
      assert.equal(await writes('download_app_update'),2);
      await release('download_app_update');
      await status('已通过签名校验');
      await js(()=>document.querySelector('.dw-quick-input').focus());
      await type('未提交的快录');
      await status('请先保存或关闭当前编辑');
      assert.ok(await js(s=>[...document.querySelectorAll(`${s} button`)].find(b=>b.textContent==='退出并安装').disabled,area));
      await press('a',2); await press('Backspace');
      await status('已通过签名校验');
      await button('退出并安装');
      await wait(`document.querySelector('${area} dialog[open]')`);
      assert.equal(await evaluate('document.activeElement.textContent'),'稍后');
      await press('Escape');
      await wait(`!document.querySelector('${area} dialog[open]')`);
      assert.equal(await writes('install_app_update'),0);
      await fault('install_app_update',true);
      await button('退出并安装');
      await wait(`document.querySelector('${area} dialog[open]')`);
      await button('确认安装');
      await status('injected');
      assert.deepEqual(await calls('install_app_update'),[updateArgs]);
      await fault('install_app_update',false);
      await button('退出并安装');
      await wait(`document.querySelector('${area} dialog[open]')`);
      await button('确认安装');
      await status('正在启动安装程序');
      assert.deepEqual(await calls('install_app_update'),[updateArgs,updateArgs]);
      assert.deepEqual(await calls('download_app_update'),[updateArgs,updateArgs]);
      await click('.dw-settings-nav-item[data-settings-section="appearance"]');
      await wait('document.querySelector(".dw-theme-seg")');
      await click('.dw-theme-seg button[aria-pressed=false]:last-child');
      await wait('document.documentElement.dataset.theme === "dark"');
      await click('.dw-settings-nav-item[data-settings-section="about"]');
      await wait(`document.querySelector('${area}')`);
      const geometry = await js(s=>{
        const section=document.querySelector(s);
        const {left,right}=section.getBoundingClientRect();
        return {left,right,viewport:innerWidth,width:section.clientWidth,scrollWidth:section.scrollWidth,overflow:[...section.querySelectorAll('*')].map(el=>({tag:el.tagName,cls:el.className,x:el.getBoundingClientRect().right})).filter(item=>item.x>right+1)};
      },area);
      assert.ok(geometry.left>=0 && geometry.right<=geometry.viewport && geometry.scrollWidth<=geometry.width+1, JSON.stringify(geometry));
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?manual-available`});
      await wait('location.search === "?manual-available" && document.querySelector(".dw-toast")?.textContent.includes("发现新版本 0.2.12")');
      await settings();
      await status('发现新版本 0.2.12');
      assert.deepEqual(await calls('check_app_update'),[{}]);
      assert.equal(await writes('download_app_update'),0);
      assert.equal(await writes('install_app_update'),0);
      await button('下载更新');
      await status('已通过签名校验');
      assert.deepEqual(await calls('download_app_update'),[updateArgs]);
      assert.equal(await writes('install_app_update'),0);
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?updates-disabled`});
      await wait('location.search === "?updates-disabled" && document.querySelector(".dw-workbench")');
      await settings();
      await status('此安装包未启用应用内更新');
      assert.ok(await evaluate(`document.querySelector('${modeControl}').disabled && document.querySelector('${area} .dw-update-action button').disabled`));
      assert.equal(await writes('check_app_update'),0);
      assert.equal(await writes('download_app_update'),0);
      assert.equal(await writes('install_app_update'),0);
      await js(()=>sessionStorage.removeItem('update-preferences'));
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?auto-failure`});
      await wait('location.search === "?auto-failure" && window.audit?.calls.some(x=>x.cmd==="download_app_update")');
      await settings();
      await status('injected');
      assert.deepEqual(await calls('check_app_update'),[{}]);
      assert.deepEqual(await calls('download_app_update'),[updateArgs]);
      assert.equal(await writes('install_app_update'),0);
      await fault('download_app_update',false);
      await button('检查更新');
      await status('已通过签名校验');
      assert.deepEqual(await calls('check_app_update'),[{},{}]);
      assert.deepEqual(await calls('download_app_update'),[updateArgs,updateArgs]);
      assert.equal(await writes('install_app_update'),0);
      log('APP_UPDATES',{automaticDownloadsWithoutInstalling:true,manualChecksAndPromptsWithoutDownloading:true,legacyGiteeIgnored:true,noSourcePicker:true,disabledUpdater:true,checkDownloadInstallRetries:true,explicitInstall:true,unsavedQuickCaptureProtected:true,githubHomepage:true,darkAtMinimumWidth:true});
    }
    if(mode==='core') {
      const history = label => `.dw-history-nav button[aria-label="${label}"]`;
      const step = label => pointerByText(`${history(label)}:enabled`, '');
      const historyState = () => js(() => [...document.querySelectorAll('.dw-history-nav button')].map(b => b.disabled));
      const monthDate = date => `document.querySelector('.dw-month-cell.is-selected')?.dataset.date === '${date}'`;
      const navigationWrites = () => js(() => audit.calls.filter(({cmd}) => /^(create_|update_|set_ui_setting|upsert_|delete_)|start_dragging/.test(cmd)));
      await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
      const before = await navigationWrites();
      assert.deepEqual(await historyState(), [true, true]);
      await byText('.dw-view-switch button','日');
      assert.deepEqual(await historyState(), [true, true], 'same location does not add history');

      await click('[aria-label="后一天"]');
      await byText('.dw-view-switch button','月');
      await wait(monthDate('2026-10-02'));
      await click('.dw-month-cell[data-date="2026-10-04"]');
      await wait(monthDate('2026-10-04'));
      await click('[aria-label="全部任务管理"]');
      await wait('document.querySelector(".dw-task-row")');
      assert.deepEqual(await historyState(), [false, true]);
      await js(() => document.querySelector('.dw-quick-input').focus());
      await press('Tab',8);
      assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), '后退');
      assert.equal(await evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
      await press('Enter');
      await wait(monthDate('2026-10-04'));

      for (const [width,height] of [[960,640],[1280,800]]) {
        await rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        assert.ok(await js(() => {
          const [brand, back, forward, quick, controls] = ['.dw-brand-name','.dw-history-nav button:first-child','.dw-history-nav button:last-child','.dw-quick-input','.dw-win-controls']
            .map(selector => document.querySelector(selector).getBoundingClientRect());
          return brand.right < back.left && back.right < forward.left && forward.right < quick.left && quick.right < controls.left
            && controls.right <= innerWidth && back.width === 32 && back.height === 32 && back.top === forward.top;
        }), `history buttons fit at ${width}×${height}`);
      }
      await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
      await step('后退');
      await wait(monthDate('2026-10-02'));
      await step('后退');
      await wait('document.querySelector(".dw-timeline-scroll") && !document.querySelector(".dw-event-title")');
      await step('后退');
      await wait('document.querySelector(".dw-event-title")?.textContent === "Audit initial"');
      assert.deepEqual(await historyState(), [true, false]);
      await byText('.dw-view-switch button','日');
      assert.deepEqual(await historyState(), [true, false], 'same location preserves forward history');
      await step('前进');
      await step('前进');
      await wait(monthDate('2026-10-02'));
      await click('[aria-label="全部任务管理"]');
      await wait('document.querySelector(".dw-task-row")');
      assert.deepEqual(await historyState(), [false, true], 'new branch clears forward history');

      await click('.dw-task-row');
      await wait('document.querySelector(".dw-insp-title-input")');
      await js(() => { const input = document.querySelector('.dw-insp-title-input'); input.focus(); input.select(); });
      await type('Unsaved navigation edit');
      await step('后退');
      await wait('document.querySelector("dialog[open]")?.textContent.includes("放弃未保存修改")');
      await byText('dialog[open] button','继续编辑');
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await evaluate('document.querySelector(".dw-insp-title-input").value'), 'Unsaved navigation edit');
      assert.deepEqual(await historyState(), [false, true]);
      await step('后退');
      await byText('dialog[open] button','放弃修改');
      await wait(monthDate('2026-10-02'));
      assert.equal(await count('.dw-drawer-right'), 0);
      await step('前进');
      await wait('document.querySelector(".dw-task-row")?.textContent.includes("Audit initial")');
      await step('后退');
      await step('后退');
      await step('后退');
      assert.deepEqual(await historyState(), [true, false]);
      assert.deepEqual(await navigationWrites(), before);
      assert.deepEqual(await js(() => [...document.querySelectorAll('.dw-history-nav button')].map(b => getComputedStyle(b).opacity)), ['0.4','1']);
      log('WORKSPACE_HISTORY',{layout:[960,1280],module:true,view:true,date:true,keyboard:true,disabledEdges:true,branchReset:true,unsavedProtection:true,navigationWrites:0});

      await pointerByText('.dw-event-title','Audit initial');
      await wait('document.querySelector(".dw-insp-title-input")');
      const shortTitleState = await js(() => {
        const el = document.querySelector('.dw-insp-title-input');
        return {
          tag: el.tagName,
          value: el.value,
          height: el.getBoundingClientRect().height,
          clipped: el.scrollHeight > el.clientHeight + 1,
          toggleCount: document.querySelectorAll('.dw-insp-title-toggle').length,
        };
      });
      assert.equal(shortTitleState.tag, 'TEXTAREA');
      assert.equal(shortTitleState.value, 'Audit initial');
      assert.equal(shortTitleState.clipped, false);
      assert.equal(shortTitleState.toggleCount, 0);

      const longTitle = '完成 Q4 客户端架构评审文档编写并与前后端团队对齐接口变更与发布排期';
      await js(() => { const el = document.querySelector('.dw-insp-title-input'); el.focus(); el.select(); });
      await type(longTitle);
      await wait('document.querySelector(".dw-insp-title-toggle")?.getAttribute("aria-expanded") === "true"');
      await press('Enter');
      const expandedTitleState = await js(() => {
        const el = document.querySelector('.dw-insp-title-input');
        const toggle = document.querySelector('.dw-insp-title-toggle');
        const tr = toggle.getBoundingClientRect();
        return {
          value: el.value,
          hasNewline: el.value.includes('\n'),
          height: el.getBoundingClientRect().height,
          clipped: el.scrollHeight > el.clientHeight + 1,
          expanded: toggle.getAttribute('aria-expanded'),
          label: toggle.getAttribute('aria-label'),
          toggleLeft: tr.left,
          toggleTop: tr.top,
        };
      });
      assert.equal(expandedTitleState.value, longTitle);
      assert.equal(expandedTitleState.hasNewline, false);
      assert.ok(expandedTitleState.height >= shortTitleState.height + 18, `expected multiline height > single line (${expandedTitleState.height} vs ${shortTitleState.height})`);
      assert.equal(expandedTitleState.clipped, false);
      assert.equal(expandedTitleState.expanded, 'true');
      assert.equal(expandedTitleState.label, '收起标题');

      await click('.dw-insp-title-toggle');
      await wait('document.querySelector(".dw-insp-title-collapsed") && !document.querySelector(".dw-insp-title-input")');
      const collapsedTitleState = await js(() => {
        const el = document.querySelector('.dw-insp-title-collapsed');
        const cs = getComputedStyle(el);
        const toggle = document.querySelector('.dw-insp-title-toggle');
        const tr = toggle.getBoundingClientRect();
        return {
          text: el.textContent,
          height: el.getBoundingClientRect().height,
          textOverflow: cs.textOverflow,
          whiteSpace: cs.whiteSpace,
          overflowX: cs.overflowX,
          overflowing: el.scrollWidth > el.clientWidth,
          expanded: toggle.getAttribute('aria-expanded'),
          label: toggle.getAttribute('aria-label'),
          toggleLeft: tr.left,
          toggleTop: tr.top,
        };
      });
      assert.equal(collapsedTitleState.text, longTitle);
      assert.ok(Math.abs(collapsedTitleState.height - shortTitleState.height) <= 1.5, `collapsed height should match 1 line (${collapsedTitleState.height} vs ${shortTitleState.height})`);
      assert.equal(collapsedTitleState.textOverflow, 'ellipsis');
      assert.equal(collapsedTitleState.whiteSpace, 'nowrap');
      assert.equal(collapsedTitleState.overflowX, 'hidden');
      assert.equal(collapsedTitleState.overflowing, true);
      assert.equal(collapsedTitleState.expanded, 'false');
      assert.equal(collapsedTitleState.label, '展开标题');
      assert.ok(Math.abs(collapsedTitleState.toggleLeft - expandedTitleState.toggleLeft) <= 1, 'toggle X should stay fixed');
      assert.ok(Math.abs(collapsedTitleState.toggleTop - expandedTitleState.toggleTop) <= 1, 'toggle Y should stay fixed');

      await click('.dw-insp-title-toggle');
      await wait('document.querySelector(".dw-insp-title-input") && !document.querySelector(".dw-insp-title-collapsed")');
      assert.ok(Math.abs(await evaluate('document.querySelector(".dw-insp-title-input").getBoundingClientRect().height') - expandedTitleState.height) <= 1.5);

      await click('.dw-insp-title-toggle');
      await wait('document.querySelector(".dw-insp-title-collapsed")');
      await click('.dw-insp-title-collapsed');
      await wait('document.activeElement === document.querySelector(".dw-insp-title-input")');
      assert.equal(await evaluate('document.querySelector(".dw-insp-title-input").selectionStart'), longTitle.length);

      await js(() => { const el = document.querySelector('.dw-insp-title-input'); el.focus(); el.select(); });
      await type('短标题');
      await wait('!document.querySelector(".dw-insp-title-toggle")');
      const shrunkHeight = await evaluate('document.querySelector(".dw-insp-title-input").getBoundingClientRect().height');
      assert.ok(Math.abs(shrunkHeight - shortTitleState.height) <= 1.5, `shrunk height should match 1 line (${shrunkHeight} vs ${shortTitleState.height})`);

      await js(() => { const el = document.querySelector('.dw-insp-title-input'); el.focus(); el.select(); });
      await type(longTitle);
      await wait('document.querySelector(".dw-insp-title-toggle[aria-expanded=true]")');
      await byText('.dw-drawer-right button','保存');
      await wait('!document.querySelector(".dw-drawer-right")');

      await pointerByText('.dw-event-title', longTitle);
      await wait('document.querySelector(".dw-insp-title-input")');
      await pause(80);
      const reopenedLongState = await js(() => {
        const el = document.querySelector('.dw-insp-title-input');
        const toggle = document.querySelector('.dw-insp-title-toggle');
        return {
          height: el?.getBoundingClientRect().height ?? 0,
          expanded: toggle?.getAttribute('aria-expanded') ?? null,
        };
      });
      assert.equal(reopenedLongState.expanded, 'true', 'reopening a saved long-title task must stay auto-expanded with toggle visible');
      assert.ok(reopenedLongState.height >= shortTitleState.height + 18);

      await click('.dw-insp-title-toggle');
      await wait('document.querySelector(".dw-insp-title-collapsed")');
      await press('Escape');
      await wait('!document.querySelector(".dw-drawer-right")');
      await pointerByText('.dw-event-title', longTitle);
      await wait('document.querySelector(".dw-insp-title-input") && document.querySelector(".dw-insp-title-toggle[aria-expanded=true]")');

      await js(() => { const el = document.querySelector('.dw-insp-title-input'); el.focus(); el.select(); });
      await type('Audit initial');
      await byText('.dw-drawer-right button','保存');
      await wait('!document.querySelector(".dw-drawer-right")');
      log('INSPECTOR_TITLE_ADAPTIVE',{shortSingleLine:true,autoExpandMultiline:true,noEnterNewline:true,collapseEllipsis:true,toggleStablePos:true,clickCollapsedFocuses:true,shrinksBack:true,reopenPersistedLong:true});

      await open('escape preserves draft');
      await click('.dw-modal button[aria-label="安排方式"]');
      await wait('!!document.querySelector("[role=listbox]")');
      await press('Escape');
      await wait('!document.querySelector("[role=listbox]")');
      assert.equal(await writes('upsert_draft'),0);
      assert.equal(await count('.dw-modal[role=dialog]'),1);
      await press('Escape');
      await wait('!document.querySelector(".dw-modal[role=dialog]")');
      assert.equal(await writes('upsert_draft'),1);
      assert.equal(await evaluate('audit.snap.drafts[0].title'),'escape preserves draft');

      await open('close preserves draft');
      await click('.dw-modal [aria-label="关闭弹窗"]');
      await wait('!document.querySelector(".dw-modal[role=dialog]")');
      await open('backdrop preserves draft');
      await js(()=>document.querySelector('.dw-modal-backdrop').dispatchEvent(new MouseEvent('mousedown',{bubbles:true})));
      await wait('!document.querySelector(".dw-modal[role=dialog]")');
      assert.deepEqual(await evaluate('audit.snap.drafts.map(d=>d.title)'),['escape preserves draft','close preserves draft','backdrop preserves draft']);

      await fault('upsert_draft',true);
      await open('draft retry');
      await press('Escape');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("暂存草稿失败")');
      assert.equal(await evaluate('document.querySelector(".dw-modal input").value'),'draft retry');
      await fault('upsert_draft',false);
      await defer('upsert_draft');
      await press('Escape');
      await wait('audit.pending.some(p=>p.cmd==="upsert_draft")');
      const draftsBefore = await writes('upsert_draft');
      await press('Escape');
      await click('.dw-modal [aria-label="关闭弹窗"]');
      assert.equal(await writes('upsert_draft'),draftsBefore);
      assert.equal(await count('.dw-modal[role=dialog]'),1);
      await release('upsert_draft');
      await wait('!document.querySelector(".dw-modal[role=dialog]")');

      await press('n',2);
      await wait('!!document.querySelector(".dw-modal-draft-row button")');
      await click('.dw-modal-draft-row button');
      await byText('.dw-modal-draft-item span','escape preserves draft');
      await wait('document.querySelector(".dw-modal input")?.value === "escape preserves draft"');
      const draftId=await evaluate('audit.snap.drafts[0].id');
      await byText('.dw-modal[role=dialog] button', '源码');
      await js(()=>document.querySelector('.dw-modal textarea').focus());
      await type('preserve note');
      await fault('create_task',true);
      await click('.dw-modal button[type=submit]');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("创建任务失败")');
      await byText('.dw-modal[role=dialog] button', '源码');
      assert.equal(await evaluate('document.querySelector(".dw-modal textarea").value'),'preserve note');
      assert.equal(await evaluate('audit.snap.tasks.length'),1);
      assert.equal(await evaluate('audit.snap.drafts.length'),4);
      await press('n',2);
      assert.equal(await evaluate('document.querySelector(".dw-modal input").value'),'escape preserves draft');
      await fault('create_task',false);
      await defer('create_task');
      await retryTwice('.dw-modal form');
      await wait('audit.pending.some(p=>p.cmd==="create_task")');
      await press('Escape');
      assert.equal(await count('.dw-modal[role=dialog]'),1);
      assert.equal(await writes('create_task'),2);
      assert.equal(await evaluate('audit.pending.find(p=>p.cmd==="create_task").args.fromDraftId'),draftId);
      await release('create_task');
      await wait('!document.querySelector(".dw-modal[role=dialog]")');
      assert.equal(await writes('delete_draft'),0);
      assert.equal(await evaluate('audit.snap.drafts.length'),3);
      assert.equal(await evaluate('audit.snap.tasks.length'),2);

      await js(()=>document.querySelector('.dw-quick-input').focus());
      await type('quick retry 高优');
      await wait('document.querySelector(".dw-quick-preview .dw-badge-p1")?.textContent === "P1"');
      assert.ok(await evaluate('!document.querySelector(".dw-quick-preview").textContent.includes("高优")'));
      await fault('create_task',true);
      await press('Enter');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("快速创建失败")');
      assert.equal(await evaluate('document.querySelector(".dw-quick-input").value'),'quick retry 高优');
      await fault('create_task',false);
      await defer('create_task');
      await retryTwice('.dw-quick-form');
      await wait('audit.pending.some(p=>p.cmd==="create_task")');
      assert.equal(await writes('create_task'),4);
      await release('create_task');
      await wait('document.querySelector(".dw-quick-input").value === ""');
      log('DRAFT_AND_TASK_SAVES',{nestedEscape:true,escapeCloseBackdrop:3,retry:true,duplicateWrites:0,atomicCommand:true});

      await click('button[aria-label="重复规则"]');
      await byText('.dw-module button','+ 新建重复规则');
      await js(()=>document.querySelector('.dw-modal input').focus());
      await type('rule retry');
      await fault('create_recurring_rule',true);
      await click('.dw-modal button[type=submit]');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("创建重复规则失败")');
      assert.equal(await evaluate('document.querySelector(".dw-modal input").value'),'rule retry');
      await fault('create_recurring_rule',false);
      await defer('create_recurring_rule');
      await retryTwice('.dw-modal form');
      await wait('audit.pending.some(p=>p.cmd==="create_recurring_rule")');
      assert.equal(await writes('create_recurring_rule'),2);
      await release('create_recurring_rule');
      await wait('!document.querySelector(".dw-modal")');
      await byText('.dw-recurring-card button','编辑');
      await js(()=>{const input=document.querySelector('.dw-modal input');input.focus();input.select();});
      await type('edit retry');
      await click('.dw-modal button[aria-label="重复频率"]');
      await wait('[...document.querySelectorAll("[role=option]")].some(el=>el.textContent.trim()==="按周")');
      await byText('[role="option"]','按周');
      await wait('document.querySelector("[aria-label=\'按周重复方式\']")');
      await byText('[aria-label="按周重复方式"] button','最后一个法定工作日');
      await wait('document.querySelector(".dw-recurring-summary-chip")?.textContent.trim() === "每周最后一个法定工作日"');
      await byText('.dw-recurring-preset-row button','每两周');
      await wait('document.querySelector(".dw-recurring-summary-chip")?.textContent.trim() === "每两周最后一个法定工作日"');
      assert.equal(await evaluate('document.querySelectorAll(".dw-weekday-picks").length'),0);
      await fault('update_recurring_rule',true);
      await click('.dw-modal button[type=submit]');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("更新重复规则失败")');
      assert.equal(await evaluate('document.querySelector(".dw-modal input").value'),'edit retry');
      await fault('update_recurring_rule',false);
      await click('.dw-modal button[type=submit]');
      await wait('!document.querySelector(".dw-modal")');
      await wait('document.querySelector(".dw-recurring-card")?.innerText.includes("每两周最后一个法定工作日")');
      const lastUpdateCall = await evaluate('[...window.audit.calls].reverse().find(c=>c.cmd==="update_recurring_rule")?.args?.input');
      assert.equal(lastUpdateCall.frequency,'weekly_last_workday');
      assert.equal(lastUpdateCall.interval,2);
      assert.deepEqual(lastUpdateCall.weekdays,[]);
      await byText('.dw-recurring-card button','编辑');
      await wait('document.querySelector("[aria-label=\'按周重复方式\'] button[aria-checked=\'true\']")?.textContent.trim() === "最后一个法定工作日"');
      assert.equal(await evaluate('document.querySelector(".dw-modal button[aria-label=\'重复频率\']")?.textContent.trim()'),'按周');
      const durBtns = await evaluate('[...document.querySelectorAll(".dw-recurring-dur-grid .dw-dur-quick-btn")].map(b=>({text:b.textContent.trim(),h:Math.round(b.getBoundingClientRect().height),sw:b.scrollWidth,cw:b.clientWidth,sh:b.scrollHeight,ch:b.clientHeight}))');
      assert.deepEqual(durBtns.map(b=>b.text),['15m','30m','45m','1h','1.5h','2h']);
      for (const b of durBtns) {
        assert.ok(b.h <= 27 && b.sh <= b.ch + 1 && b.sw <= b.cw + 1, `Quick duration button overflow/wrap: ${JSON.stringify(b)}`);
      }
      await byText('.dw-recurring-dur-grid .dw-dur-quick-btn','1.5h');
      await wait('document.querySelector(".dw-recurring-dur-grid .dw-dur-quick-btn.is-accent")?.textContent.trim() === "1.5h"');
      await click('.dw-modal button[aria-label="关闭弹窗"]');
      await wait('!document.querySelector(".dw-modal")');
      await byText('.dw-recurring-card button','归档');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal")');
      assert.equal(await writes('archive_recurring_rule'),0);
      await byText('.dw-recurring-card button','归档');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','确认归档');
      await wait('!document.querySelector("dialog.dw-modal") && !document.querySelector(".dw-recurring-card")');
      assert.equal(await writes('archive_recurring_rule'),1);
      await js(()=>[...document.querySelectorAll('.dw-tab-btn')].find(b=>b.textContent.includes('已归档')).click());
      await wait('document.querySelectorAll(".dw-recurring-card.is-archived").length === 1');
      await byText('.dw-recurring-card button','恢复规则');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal")');
      assert.equal(await writes('restore_recurring_rule'),0);
      await byText('.dw-recurring-card button','恢复规则');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','确认恢复');
      await wait('!document.querySelector("dialog.dw-modal") && document.querySelectorAll(".dw-recurring-card.is-archived").length === 0');
      assert.equal(await writes('restore_recurring_rule'),1);
      await js(()=>[...document.querySelectorAll('.dw-tab-btn')].find(b=>b.textContent.includes('当前规则')).click());
      await wait('document.querySelectorAll(".dw-recurring-card").length === 1');
      // Direct deletion from 当前规则 (cancel, fault retry, success)
      await byText('.dw-recurring-card button','删除');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal")');
      assert.equal(await writes('delete_recurring_rule'),0);
      await byText('.dw-recurring-card button','删除');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await fault('delete_recurring_rule',true);
      await byText('dialog.dw-modal[open] button','确认删除');
      await wait('document.querySelector("dialog.dw-modal[open] [role=alert]")?.textContent.includes("删除未完成")');
      await fault('delete_recurring_rule',false);
      await byText('dialog.dw-modal[open] button','确认删除');
      await wait('!document.querySelector("dialog.dw-modal") && document.querySelectorAll(".dw-recurring-card").length === 0');
      assert.equal(await writes('delete_recurring_rule'),2);
      // Create a rule, archive it, then permanently delete it in 已归档 (cancel, fault retry, success)
      await byText('.dw-module-header button','+ 新建重复规则');
      await wait('document.querySelector(".dw-modal input")');
      await js(()=>{const input=document.querySelector('.dw-modal input');input.focus();});
      await type('archive purge rule');
      await click('.dw-modal button[type=submit]');
      await wait('!document.querySelector(".dw-modal") && document.querySelectorAll(".dw-recurring-card").length === 1');
      await byText('.dw-recurring-card button','归档');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','确认归档');
      await wait('!document.querySelector("dialog.dw-modal") && document.querySelectorAll(".dw-recurring-card").length === 0');
      await js(()=>[...document.querySelectorAll('.dw-tab-btn')].find(b=>b.textContent.includes('已归档')).click());
      await wait('document.querySelectorAll(".dw-recurring-card.is-archived").length === 1');
      await byText('.dw-recurring-card button','彻底删除');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal")');
      assert.equal(await writes('delete_recurring_rule'),2);
      await byText('.dw-recurring-card button','彻底删除');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await fault('delete_recurring_rule',true);
      await byText('dialog.dw-modal[open] button','确认彻底删除');
      await wait('document.querySelector("dialog.dw-modal[open] [role=alert]")?.textContent.includes("彻底删除未完成")');
      await fault('delete_recurring_rule',false);
      await byText('dialog.dw-modal[open] button','确认彻底删除');
      await wait('!document.querySelector("dialog.dw-modal") && document.querySelectorAll(".dw-recurring-card.is-archived").length === 0');
      assert.equal(await writes('delete_recurring_rule'),4);
      log('RECURRING_FORM',{createRetry:true,updateRetry:true,quickDuration15hSingleLine:true,duplicateWrites:0,archiveConfirm:true,archiveCommand:true,archivedTab:true,restoreConfirm:true,restoreCommand:true,activeDeleteConfirm:true,archivedPurgeConfirm:true});
    }
    if(mode==='calendar') {
      await js(()=>{const g=document.querySelector('.dw-timeline-grid');g.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,clientY:g.getBoundingClientRect().top+980}));});
      await wait('document.activeElement?.closest(".dw-inline-create")');
      await type('calendar retry');
      const header = await evaluate('document.querySelector(".dw-inline-create-top").textContent');
      assert.ok(header.includes(`安排到 ${Number(day.slice(5,7))}月${Number(day.slice(8))}日`));
      await click('button[aria-label="后一天"]');
      assert.equal(await count('.dw-grid-ghost'),0);
      assert.equal(await evaluate('document.querySelector(".dw-inline-create-top").textContent'),header);
      await fault('create_task',true);
      await click('.dw-inline-create button[type=submit]');
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("创建失败")');
      assert.equal(await evaluate('document.querySelector(".dw-inline-create input").value'),'calendar retry');
      await fault('create_task',false);
      await defer('create_task');
      await retryTwice('.dw-inline-create form');
      await wait('audit.pending.some(p=>p.cmd==="create_task")');
      assert.equal(await writes('create_task'),2);
      const actual=await evaluate('audit.pending.find(p=>p.cmd==="create_task").args.input');
      assert.deepEqual([actual.date,actual.dateStart,actual.dateEnd,actual.startMin],[day,day,day,975]);
      await release('create_task');
      await wait('!document.querySelector(".dw-inline-create")');
      await click('button[aria-label="前一天"]');
      await wait('[...document.querySelectorAll(".dw-event-title")].some(el=>el.textContent.includes("calendar retry"))');
      log('INLINE_PINNED_DATE',{openedOn:day,submittedOn:actual.date,startMin:actual.startMin,retry:true,duplicateWrites:0});

      const enterToday = async () => {
        await byText('.dw-view-switch button','月');
        await wait('document.querySelector(".dw-month-day-num.is-today")');
        await js(()=>document.querySelector('.dw-month-day-num.is-today').closest('.dw-month-cell').dispatchEvent(new MouseEvent('dblclick',{bubbles:true})));
        await wait('document.querySelector(".dw-timeline-scroll")');
      };
      const scrollTop = () => evaluate('document.querySelector(".dw-timeline-scroll").scrollTop');
      const assertVisibleBlock = title => js(title=>{
        const scroll = document.querySelector('.dw-timeline-scroll').getBoundingClientRect();
        const block = [...document.querySelectorAll('.dw-event-block')].find(el=>el.innerText.includes(title)).getBoundingClientRect();
        if (block.top < scroll.top || block.bottom > scroll.bottom) throw Error(`Block not in view: ${title}`);
      },title);
      const beforeNavigation = await writes('create_task');
      await enterToday();
      assert.ok(await scrollTop() > 400, 'month entry should scroll toward the earliest task, not 09:00');
      await assertVisibleBlock('Audit initial');
      assert.equal(await writes('create_task'),beforeNavigation);

      const showQuickTime = async () => {
        const { x, y } = await js(() => {
          const r = document.querySelector('.dw-quick-input').getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
        await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await wait('document.querySelector(".dw-quick-help-btn")');
        await click('.dw-quick-help-btn');
        await wait('document.querySelector(".dw-quick-hint-row .dw-hint-chip")');
      };
      const quickTime = () => evaluate('document.querySelector(".dw-quick-hint-row .dw-hint-chip").textContent.trim()');
      assert.deepEqual(
        await js(() => ({
          helpBtns: document.querySelectorAll('.dw-top-capture .dw-quick-help-btn').length,
          tabKbds: document.querySelectorAll('.dw-top-capture .switch-tip kbd').length,
          draftTips: document.querySelectorAll('.dw-top-capture .switch-tip').length,
          modeTip: document.querySelector('.dw-top-capture .dw-capture-modes')?.getAttribute('data-dw-tip') || '',
          modeTipKbd: document.querySelector('.dw-top-capture .dw-capture-modes')?.getAttribute('data-dw-tip-kbd') || '',
        })),
        { helpBtns: 0, tabKbds: 0, draftTips: 0, modeTip: '输入时切换任务 / 便签', modeTipKbd: 'Tab' },
        'collapsed empty quick capture must omit ? and Tab keycap while keeping Tab hover tip on mode switcher',
      );
      await showQuickTime();
      assert.equal(await quickTime(),'09:00');
      await js(()=>audit.tickClock('2026-10-01T01:22:00Z'));
      await wait('document.querySelector(".dw-quick-hint-row .dw-hint-chip").textContent.trim() === "09:15"');
      await js(()=>document.querySelector('.dw-quick-input').focus());
      await type('Dynamic time /');
      await click('.dw-quick-hint-row .dw-hint-chip');
      assert.equal(await evaluate('document.querySelector(".dw-quick-input").value.trim()'),'Dynamic time 09:15');
      await js(()=>document.querySelector('.dw-quick-form').requestSubmit());
      await wait('audit.snap.tasks.some(t=>t.title==="Dynamic time" && t.mode==="timeline" && t.startMin===555)');

      // Verify draft indicator still appears when blurred with unsaved text, and expanded note pin icon matches NotesView
      await js(() => document.querySelector('.dw-quick-input')?.focus());
      await type('unsaved draft');
      await press('Escape');
      await wait('document.querySelector(".dw-top-capture .switch-tip")?.textContent?.trim() === "草稿"');
      await js(() => document.querySelector('.dw-quick-input')?.focus());
      await js(() => {
        const el = document.querySelector('.dw-quick-input');
        el.select();
      });
      await press('Backspace');
      await click('.dw-top-capture .dw-capture-modes button:last-child');
      await wait('document.querySelector(".dw-top-capture .expand")');
      await click('.dw-top-capture .expand');
      await wait('document.querySelector(".dw-top-capture button[aria-label=\'置顶便签\']")');
      const pinBefore = await js(() => {
        const btn = document.querySelector('.dw-top-capture button[aria-label="置顶便签"]');
        const svg = btn?.querySelector('svg');
        const path = svg?.querySelector('path');
        return {
          title: btn?.getAttribute('title'),
          ariaPressed: btn?.getAttribute('aria-pressed'),
          width: svg?.getAttribute('width'),
          height: svg?.getAttribute('height'),
          fill: svg?.getAttribute('fill'),
          strokeWidth: svg?.getAttribute('stroke-width'),
          d: path?.getAttribute('d'),
        };
      });
      assert.deepEqual(pinBefore, {
        title: '置顶便签',
        ariaPressed: 'false',
        width: '14',
        height: '14',
        fill: 'none',
        strokeWidth: '2',
        d: 'M16 3l5 5-2 2-2-1-4 4 1 5-2 2-4-4-5 5-1-1 5-5-4-4 2-2 5 1 4-4-1-2 2-2z',
      });
      await click('.dw-top-capture button[aria-label="置顶便签"]');
      await wait('document.querySelector(".dw-top-capture button[aria-label=\'取消置顶\']")');
      const pinAfter = await js(() => {
        const btn = document.querySelector('.dw-top-capture button[aria-label="取消置顶"]');
        const svg = btn?.querySelector('svg');
        return {
          title: btn?.getAttribute('title'),
          ariaPressed: btn?.getAttribute('aria-pressed'),
          fill: svg?.getAttribute('fill'),
        };
      });
      assert.deepEqual(pinAfter, { title: '取消置顶', ariaPressed: 'true', fill: 'currentColor' });
      await press('Escape');

      const reload = async query => {
        await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/${query}`});
        await wait(`location.search === ${JSON.stringify(query)} && window.audit?.calls.some(x=>x.cmd==="list_recurring_occurrences_range") && document.querySelector(".dw-workbench")`);
      };
      await reload('?snap-30');
      await showQuickTime();
      await js(()=>audit.tickClock('2026-10-01T01:22:00Z'));
      await wait('document.querySelector(".dw-quick-hint-row .dw-hint-chip").textContent.trim() === "09:30"');
      await js(()=>audit.tickClock('2026-10-01T15:59:00Z'));
      await wait('document.querySelector(".dw-quick-hint-row .dw-hint-chip").textContent.trim() === "23:30"');

      await reload('?recurring-only');
      await enterToday();
      await release('list_recurring_occurrences_range');
      await wait('[...document.querySelectorAll(".dw-event-block")].some(el=>el.innerText.includes("Early occurrence"))');
      assert.ok(await scrollTop() < 400, 'late-arriving recurring block should override the time fallback');
      await assertVisibleBlock('Early occurrence');
      assert.equal(await writes('create_task'),0);

      await reload('?empty-day');
      await byText('.dw-view-switch button','月');
      await byText('.dw-view-switch button','日');
      await wait('document.querySelector(".dw-timeline-scroll")?.scrollTop === 400');
      assert.equal(await writes('create_task'),0);
      log('QUICK_TIME_AND_MONTH_ENTRY',{liveTime:true,snap15:true,snap30:true,noMidnightRollover:true,task:true,delayedRecurring:true,emptyFallback:true,navigationWrites:0});
    }
    if(mode==='trash') {
      await wait('!!document.querySelector(".dw-event-title")');
      await pointerByText('.dw-event-title','Audit initial');
      await wait('!!document.querySelector(".dw-drawer-right")');
      await js(()=>{const input=document.querySelector('.dw-drawer-right .dw-insp-title-input');input.focus();});
      await type(' edited');
      await wait('!!document.querySelector(".dw-insp-dirty-badge")');
      await press('Escape');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'继续编辑');
      await byText('dialog.dw-modal[open] button','继续编辑');
      await wait('!document.querySelector("dialog.dw-modal[open]") && !!document.querySelector(".dw-drawer-right")');
      await byText('.dw-drawer-right button','取消');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','放弃修改');
      await wait('!document.querySelector("dialog.dw-modal[open]") && !document.querySelector(".dw-drawer-right")');
      assert.equal(await writes('update_task'),0);
      assert.equal(await evaluate('document.querySelector(".dw-event-title").textContent'),'Audit initial');

      await pointerByText('.dw-event-title','Audit initial');
      await wait('!!document.querySelector(".dw-drawer-right")');
      await byText('.dw-drawer-right button','移入回收站');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement.textContent.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await writes('soft_delete_task'),0);
      await byText('.dw-drawer-right button','移入回收站');
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','确认移入');
      await wait('!document.querySelector("dialog.dw-modal[open]") && !document.querySelector(".dw-drawer-right")');
      assert.equal(await writes('soft_delete_task'),1);

      await click('button[aria-label="回收站"]');
      await wait('document.querySelectorAll(".dw-module .dw-task-row").length === 3');
      assert.equal(await count('.dw-trash-countdown'),3);
      assert.ok(await evaluate('document.querySelector(".dw-trash-countdown").title.includes("天后彻底删除")'));
      const restoreBtn=()=>pointerByText('.dw-module button','恢复');
      const purge=()=>pointerByText('.dw-module button','彻底删除');
      const empty=()=>pointerByText('.dw-module button','清空已删任务');
      assert.equal(await evaluate('getComputedStyle(document.querySelector("dialog")).display'),'none');
      assert.ok(await evaluate('[...document.querySelectorAll(".dw-module button")].find(b=>b.textContent.trim()==="彻底删除").classList.contains("dw-btn-danger-outline")'));
      await restoreBtn();
      await wait('!!document.querySelector("dialog[open]")');
      assert.equal(await evaluate('document.activeElement.textContent.trim()'),'取消');
      await byText('dialog[open] button','取消');
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await writes('restore_task'),0);
      await restoreBtn();
      await wait('!!document.querySelector("dialog[open]")');
      await byText('dialog[open] button','确认恢复');
      await wait('!document.querySelector("dialog[open]") && document.querySelectorAll(".dw-module .dw-task-row").length === 2');
      assert.equal(await writes('restore_task'),1);
      await purge();
      await wait('!!document.querySelector("dialog[open]")');
      assert.equal(await evaluate('document.activeElement.textContent.trim()'),'取消');
      assert.ok(await evaluate('document.querySelector("dialog[open]").innerText.includes("Audit initial")'));
      await byText('dialog[open] button','取消');
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await writes('purge_task'),0);
      await empty();
      await wait('!!document.querySelector("dialog[open]")');
      assert.ok(await evaluate('document.querySelector("dialog[open]").innerText.includes("2 项任务")'));
      await press('Escape');
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await writes('empty_trash'),0);
      assert.equal(await count('.dw-task-row'),2);
      await purge();
      await defer('purge_task');
      await pointerByText('dialog[open] button','确认彻底删除');
      await wait('audit.pending.some(p=>p.cmd==="purge_task")');
      await press('Escape');
      assert.equal(await count('dialog[open]'),1);
      await byText('dialog[open] button','确认彻底删除');
      assert.equal(await writes('purge_task'),1);
      await release('purge_task');
      await wait('!document.querySelector("dialog[open]") && document.querySelectorAll(".dw-task-row").length === 1');
      await empty();
      await byText('dialog[open] button','确认清空');
      await wait('!document.querySelector("dialog[open]") && !document.querySelector(".dw-task-row")');
      assert.equal(await writes('empty_trash'),1);
      assert.equal(await evaluate('audit.snap.trashedNotes.length'),1);
      await click('.dw-trash .dw-capture-modes button:last-child');
      await wait('document.querySelector(".dw-trash-name")?.textContent.includes("Saved note")');
      await pointerByText('.dw-module button','清空已删便签');
      await wait('document.querySelector("dialog[open]")?.innerText.includes("1 条便签")');
      assert.ok(await evaluate('document.querySelector("dialog[open]").innerText.includes("任务不受影响")'));
      await byText('dialog[open] button','确认清空');
      await wait('!document.querySelector("dialog[open]") && !document.querySelector(".dw-task-row")');
      assert.deepEqual(await js(() => audit.calls.filter(x => x.cmd === 'empty_trash').map(x => x.args)),[{kind:'task'},{kind:'note'}]);
      log('TRASH_CONFIRMATION',{cancelWrites:0,softDeleteWrites:1,restoreWrites:1,purgeWrites:1,emptyWrites:2,safeFocus:true});
    }
    if(mode==='consistency') {
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?note-preview`});
      await wait('location.search==="?note-preview" && document.querySelector(".dw-sub-check-btn")');
      const block = '[data-locate-task-id="audit-task"]';
      await js(s=>{
        const el = document.querySelector(s);
        el.style.width='394px';
        el.scrollIntoView({block:'center'});
      },block);
      const hoverNoteTarget = async selector => {
        const point = await js(s=>{
          const r = [...document.querySelectorAll(s)].find(el=>el.offsetWidth).getBoundingClientRect();
          return {x:r.left+r.width/2, y:r.top+r.height/2};
        },selector);
        await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
        return point;
      };
      assert.deepEqual(await js(() => [...document.querySelectorAll('.dw-event-block .dw-focus-count')].map(el => ({
        title: el.closest('.dw-event-left')?.querySelector('.dw-event-title')?.textContent?.trim(),
        count: el.textContent?.trim(),
        visible: el.offsetWidth > 0,
      }))), [
        {title:'整理复盘材料', count:'2', visible:true},
        {title:'收集反馈', count:'1', visible:true},
        {title:'每日记录', count:'1', visible:true},
      ]);
      for (const theme of ['dark','light']) {
        await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        await wait(`document.documentElement.dataset.theme==="${theme}"`);
        for (const selector of ['.dw-event-title','.dw-note-text','.dw-note-badge-compact']) {
          await hoverNoteTarget(selector);
          await wait(selector==='.dw-event-title' ? 'document.querySelector(".dw-tooltip.is-visible .dw-tooltip-row-value.is-note")'
            : `document.querySelector(".dw-tooltip.is-visible .dw-tooltip-text")?.textContent===audit.snap.tasks.find(t=>t.id==="${selector==='.dw-note-badge-compact' ? 'brief':'audit-task'}").note.trim()`);
          const bounds = await js(s=>{
            const tip = document.querySelector('.dw-tooltip');
            const r = tip.getBoundingClientRect(), b = document.querySelector(s).getBoundingClientRect();
            return {width:r.width,height:r.height,inside:r.left>=7 && r.right<=innerWidth-7 && r.top>=7 && r.bottom<=innerHeight-7,
              clear:r.bottom<=b.top || r.top>=b.bottom,rows:tip.querySelectorAll('.dw-tooltip-row').length,
              focusVisible:Boolean(document.querySelector(`${s} .dw-focus-count`)?.offsetWidth)};
          },selector==='.dw-note-badge-compact' ? '[data-locate-task-id="brief"]' : block);
          assert.ok(bounds.inside && bounds.clear && bounds.width<=340 && bounds.height<=180, selector+JSON.stringify(bounds));
          if (selector==='.dw-event-title') {
            assert.equal(bounds.rows,5);
            assert.equal(bounds.focusVisible,true);
          }
        }
        await hoverNoteTarget('.dw-event-title');
        await wait('document.querySelector(".dw-tooltip.is-visible .dw-tooltip-row-value.is-note")');
        const point = await hoverNoteTarget('.dw-sub-check-btn');
        await wait('!document.querySelector(".dw-tooltip")');
        await rpc('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
        await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
        const done = theme==='dark';
        await wait(`document.querySelector(".dw-sub-check-btn").classList.contains("is-checked")===${done}`);
        assert.deepEqual(await evaluate('audit.calls.findLast(x=>x.cmd==="set_subtask_done").args'),{taskId:'audit-task',subtaskId:'整理提纲',done});
        await click('.dw-note-copy-btn');
        assert.ok(await evaluate('audit.copied===audit.snap.tasks[0].note'));
      }
      await js(s=>{ document.querySelector(s).style.width='180px'; },block);
      await hoverNoteTarget('.dw-event-title');
      await wait('document.querySelector(".dw-tooltip.is-visible")?.textContent.includes("累计 2 次，50 分钟")');
      assert.equal(await js(s=>document.querySelector(`${s} .dw-focus-count`).offsetWidth,block),0);
      assert.equal(await writes('set_subtask_done'),2);
      log('TIMELINE_NOTE_PREVIEW',{bounded:true,subtaskToggle:true,copyFullNote:true,timelineFocusCounts:3,narrowFallback:true});
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?focus-review`});
      await wait('location.search==="?focus-review" && document.querySelector(".dw-event-left .dw-focus-count")?.textContent==="2"');
      const center = await js(async () => {
        // The initial timeline scroll dismisses pending tooltips. Let it settle before hovering.
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const target = document.querySelector('.dw-event-left .dw-focus-count');
        const rect = target.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        if (!target.contains(document.elementFromPoint(x, y))) throw Error('focus count is not hittable');
        return {x, y};
      });
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',...center});
      await wait('document.querySelector(".dw-tooltip-sub")?.textContent.includes("今日专注 1 次，25 分钟")');
      assert.ok(await evaluate('document.querySelector(".is-compact .dw-focus-count").offsetWidth>0'));
      assert.equal(await count('.dw-pool-card-meta .dw-focus-count'),1);
      assert.equal(await writes('pomodoro_history'),0);
      await js(()=>document.querySelector('[data-locate-task-id="audit-task"]').focus());
      await press('Enter');
      await wait('document.querySelector(".dw-task-focus")?.textContent.includes("50 分钟")');
      await click('.dw-task-focus > button');
      await wait('document.querySelectorAll(".dw-task-focus .dw-focus-entry").length===2');
      await js(()=>{
        audit.sessions[0].actualSeconds+=8;
        audit.sessions[0].endedAt='2026-10-01T00:55:08Z';
        audit.emit('pomodoro:state-updated',{...audit.pomodoro,revision:1,historyRevision:1});
      });
      await wait('document.querySelector(".dw-task-focus")?.textContent.includes("含心流 8 秒") && document.querySelector(".dw-task-focus > button").textContent.includes("50 分钟 8 秒")');
      await press('Escape');
      await wait('!document.querySelector(".dw-drawer-right")');
      await click('button[aria-label="全部任务管理"]');
      await wait('document.querySelector(".dw-task-row-meta .dw-focus-count")');
      await click('button[aria-label="多维看板"]');
      await wait('document.querySelector(".dw-insights-kpi-grid")');
      const kpis = await evaluate('document.querySelector(".dw-insights-kpi-grid").textContent');
      await fault('pomodoro_history',true);
      await byText('.dw-tab-btn','番茄专注');
      await wait('document.querySelector(".dw-insights-status-banner")?.textContent.includes("无法读取专注记录")');
      await fault('pomodoro_history',false);
      await click('.dw-insights-status-banner button');
      await wait('document.querySelector(".dw-focus-summary")?.textContent.includes("2 小时 30 分钟 8 秒")');
      assert.equal(await count('.dw-focus-group'),5);
      await click('.dw-focus-group > button');
      await wait('document.querySelectorAll(".dw-focus-group .dw-focus-entry").length===2');
      await byText('.dw-tab-btn','按标签');
      await wait('document.querySelector(".dw-focus-ranking")?.textContent.includes("标签未知")');
      assert.ok(await evaluate('document.querySelector(".dw-focus-ranking").textContent.includes("自由专注")'));
      await byText('.dw-tab-btn','时段热力图');
      await wait('document.querySelectorAll(".dw-focus-hour [role=img]").length===168');
      await defer('pomodoro_history');
      await byText('.dw-tab-btn','本周');
      await wait('audit.pending.some(r=>r.cmd==="pomodoro_history")');
      await js(()=>audit.defer.delete('pomodoro_history'));
      await click('[aria-label="上一周期"]');
      await wait('document.querySelector(".dw-focus-summary")?.textContent.includes("50 分钟")');
      assert.equal(await count('.dw-focus-matrix'),1);
      assert.equal(await evaluate('document.querySelector(".dw-focus-review .dw-insights-list-title").textContent'),'标签分布');
      await release('pomodoro_history');
      await js(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
      assert.equal(await count('.dw-focus-group'),2);
      await click('[aria-label="上一周期"]');
      await wait('document.querySelector(".dw-focus-summary")?.textContent.includes("25 分钟")');
      await click('[aria-label="上一周期"]');
      await wait('document.querySelector(".dw-focus-empty")');
      await byText('.dw-tab-btn','近 30 天');
      await byText('.dw-tab-btn','任务完成');
      await wait('document.querySelector(".dw-insights-kpi-grid")');
      assert.equal(await evaluate('document.querySelector(".dw-insights-kpi-grid").textContent'),kpis);
      log('FOCUS_REVIEW',{history:true,overtime:true,periodRace:true,retry:true,kpisUnchanged:true});
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/`});
      await wait('!location.search && document.querySelector(".dw-workbench")');
      await click('button[aria-label="重复规则"]');
      await wait('document.querySelectorAll(".dw-recurring-card").length === 2');
      const previews = await evaluate('[...document.querySelectorAll(".dw-recurring-card")].map(c=>c.innerText)');
      assert.match(previews[0], /下次安排：10月8日 09:30/);
      assert.match(previews[1], /下次安排：10月10日 09:30/);

      await click('button[aria-label="日程"]');
      await byText('.dw-view-switch button','月');
      const nextMonth = () => click('.dw-canvas button[aria-label="下个月"]');
      await defer('list_recurring_occurrences_range');
      await nextMonth();
      await wait('audit.pending.length === 1');
      await nextMonth();
      await wait('audit.pending.length === 2 && document.querySelector(".dw-occurrence-status")?.textContent.includes("正在加载")');
      await js(()=>audit.pending.pop().resolve());
      await wait('!document.querySelector(".dw-occurrence-status") && document.querySelector(".dw-canvas").innerText.includes("Range 2")');
      await release('list_recurring_occurrences_range');
      // Let the older reply pass through React before checking the current month's content.
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.match(await evaluate('document.querySelector(".dw-canvas").innerText'), /Range 2/);
      await fault('list_recurring_occurrences_range',true);
      await nextMonth();
      await wait('document.querySelector(".dw-occurrence-status")?.textContent.includes("加载失败")');
      assert.doesNotMatch(await evaluate('document.querySelector(".dw-canvas").innerText'), /Range 2/);
      await fault('list_recurring_occurrences_range',false);
      await click('.dw-occurrence-status button');
      await wait('!document.querySelector(".dw-occurrence-status") && document.querySelector(".dw-canvas").innerText.includes("Range 3")');
      log('OCCURRENCES',{newestRangeWins:true,retry:true,holidayPreview:true,makeupDayPreview:true});

      await click('button[aria-label="设置"]');
      const lunar = '.dw-settings-card [role=switch]';
      await wait(`document.querySelector('${lunar}')?.getAttribute('aria-checked') === 'true'`);
      await fault('set_ui_setting',true);
      await click(lunar);
      await wait('document.querySelector(".dw-toast.is-error")?.innerText.includes("保存设置失败")');
      assert.equal(await js(sel=>document.querySelector(sel).getAttribute('aria-checked'),lunar),'true');
      assert.equal(await evaluate('audit.snap.settings["ui.show_lunar"]'),'true');
      await fault('set_ui_setting',false);
      await defer('set_ui_setting');
      await js(sel=>{const el=document.querySelector(sel);el.click();el.click();},lunar);
      await wait(`audit.pending.length === 1 && document.querySelector('${lunar}').disabled`);
      assert.equal(await writes('set_ui_setting'),2);
      assert.equal(await js(sel=>document.querySelector(sel).getAttribute('aria-checked'),lunar),'true');
      await release('set_ui_setting');
      await wait(`document.querySelector('${lunar}')?.getAttribute('aria-checked') === 'false'`);
      assert.equal(await evaluate('audit.snap.settings["ui.show_lunar"]'),'false');

      await click('.dw-settings-nav-item[data-settings-section="floating"]');
      await wait('document.querySelector("#dw-settings-section-floating .dw-shortcut-setting")');
      await testFloatingShortcuts({rpc,js,evaluate,wait,press,byText,pointerByText,defer,log});

      // Verify configurable main-window New Task shortcut + Quick Capture relative date prefix
      await click('.dw-settings-nav-item[data-settings-section="timeline"]');
      await wait('document.querySelector("#dw-settings-section-timeline .dw-shortcut-trigger")');
      await click('#dw-settings-section-timeline .dw-shortcut-trigger');
      await wait('document.activeElement?.getAttribute("aria-label") === "录入新建任务快捷键"');
      await press('c', 2); // Ctrl+C reserved
      await wait('document.querySelector("#dw-settings-section-timeline .dw-shortcut-feedback")?.textContent.includes("编辑")');
      assert.equal(await evaluate('document.querySelector("#dw-settings-section-timeline .dw-shortcut-editor .dw-btn-primary").disabled'), true);
      await press('n', 10); // Ctrl+Shift+N (2 + 8)
      await wait('document.querySelector("#dw-settings-section-timeline .dw-shortcut-capture-input")?.value === "Ctrl+Shift+N"');
      assert.equal(await evaluate('document.querySelector("#dw-settings-section-timeline .dw-shortcut-editor .dw-btn-primary").disabled'), false);
      await click('#dw-settings-section-timeline .dw-shortcut-editor .dw-btn-primary');
      await wait('audit.snap.settings["ui.shortcut.new_task"] === "Ctrl+Shift+N" && !document.querySelector("#dw-settings-section-timeline .dw-shortcut-editor")');
      // Old Ctrl+N must no longer open CreateModal; new Ctrl+Shift+N must open CreateModal
      await press('n', 2);
      await pause(80);
      assert.equal(await count('.dw-modal'), 0);
      await press('n', 10);
      await wait('document.activeElement?.placeholder?.includes("标题")');
      await press('Escape');
      await wait('!document.querySelector(".dw-modal")');
      // Reset to default Ctrl+N
      await click('#dw-settings-section-timeline .dw-shortcut-reset-btn');
      await wait('audit.snap.settings["ui.shortcut.new_task"] === "Ctrl+N"');
      log('NEW_TASK_SHORTCUT',{reservedRejected:true,rebind:true,oldInactive:true,resetDefault:true});

      await js(()=>document.querySelector('.dw-quick-detail-btn').focus());
      await press('Enter');
      await wait('document.activeElement?.placeholder?.includes("标题")');
      for (const mods of [0,8]) for (let i=0;i<14;i++) {
        await press('Tab',mods);
        assert.ok(await evaluate('!!document.activeElement.closest(".dw-modal")'));
      }
      assert.ok(await evaluate('document.querySelector(".dw-titlebar").inert && document.querySelector(".dw-workspace-body").inert'));
      await click('.dw-modal [aria-label="安排方式"]');
      await pointerByText('[role=option]','全天 / 多日');
      await click('.dw-modal [aria-label="开始日期"]');
      await wait('!!document.querySelector(".dw-modal .dw-date-popover")');
      await press('Escape');
      await wait('!document.querySelector(".dw-date-popover")');
      assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'开始日期');
      await click('.dw-modal [aria-label="开始日期"]');
      await pointerByText('.dw-date-popover button','今天');
      await wait('!document.querySelector(".dw-date-popover")');
      await press('Escape');
      await wait('!document.querySelector(".dw-modal") && document.activeElement.matches(".dw-quick-detail-btn")');
      assert.equal(await writes('upsert_draft'),0);
      log('SETTINGS_AND_FOCUS',{failureRetainsValue:true,retry:true,tabAndShiftTab:true,popups:true,restoredFocus:true});

      await js(()=>document.querySelector('.dw-quick-input').focus());
      await type('send #workshop');
      await press('Enter');
      await wait('audit.snap.tasks.some(t=>t.title==="send" && t.tagId==="shop" && t.mode==="flex")');
      await click('.dw-settings-nav-item[data-settings-section="tags"]');
      await wait('document.querySelector(".dw-tag-mgmt-row")');
      await js(()=>[...document.querySelectorAll('.dw-settings-card span')].find(el=>el.textContent==='#work').parentElement.parentElement.querySelector('.dw-btn-text-danger').click());
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      assert.equal(await evaluate('document.activeElement?.textContent?.trim()'),'取消');
      await byText('dialog.dw-modal[open] button','取消');
      await wait('!document.querySelector("dialog.dw-modal")');
      assert.equal(await writes('delete_tag'),0);
      await js(()=>[...document.querySelectorAll('.dw-settings-card span')].find(el=>el.textContent==='#work').parentElement.parentElement.querySelector('.dw-btn-text-danger').click());
      await wait('!!document.querySelector("dialog.dw-modal[open]")');
      await byText('dialog.dw-modal[open] button','确认删除');
      await wait('!document.querySelector("dialog.dw-modal") && audit.snap.tags.every(t=>t.id!=="work")');
      assert.equal(await writes('delete_tag'),1);
      await click('button[aria-label="草稿箱"]');
      await click('.dw-draft-card');
      await wait('document.querySelector(".dw-modal input")?.value === "Tagged draft"');
      assert.match(await evaluate('document.querySelector(\'.dw-modal [aria-label="任务标签"]\').innerText'), /无标签/);
      await click('.dw-modal button[type=submit]');
      await wait('!document.querySelector(".dw-modal") && audit.snap.tasks.some(t=>t.title==="Tagged draft" && t.tagId==="")');
      assert.equal(await evaluate('audit.calls.findLast(x=>x.cmd==="create_task").args.fromDraftId'),'tagged-draft');

      await click('button[aria-label="日程"]');
      await byText('.dw-view-switch button','日');
      await byText('.dw-canvas button','回到今天');
      await wait('document.querySelector(".dw-event-title")?.textContent === "Audit initial"');
      async function drag(selector, delta, start, duration, modifiers=0, releaseDelta=delta, releaseStart=start, releaseDuration=duration) {
        const {x,y} = await js(sel=>{const el=document.querySelector(sel);el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.left+r.width*0.6,y:r.top+r.height/2};},selector);
        await rpc('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1,modifiers});
        await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:y+delta,buttons:1,modifiers});
        const block = 'document.querySelector(".dw-event-block")';
        await wait(`${block}.style.top === '${start}px' && ${block}.style.height === '${duration}px'`);
        await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',x,y:y+releaseDelta,button:'left',clickCount:1,modifiers});
        await wait(`audit.snap.tasks[0].startMin === ${releaseStart} && audit.snap.tasks[0].duration === ${releaseDuration}`);
      }
      await drag('.dw-event-block',15,615,61,0,30,630,61);
      await drag('.dw-event-block .dw-resize-bottom',-16,630,45);
      await drag('.dw-event-block .dw-resize-top',-8,620,55,1);
      assert.equal(await writes('update_task'),3);
      log('TAGS_AND_DRAG',{longTagWins:true,restoredDraftCleared:true,absoluteMove:true,absoluteResize:true,altSnap:true,releaseCoordinates:true});

      const mouse = (type, point, buttons) => rpc('Input.dispatchMouseEvent',{type,...point,buttons,button:buttons || type!=='mouseMoved' ? 'left' : 'none',clickCount:1});
      const pointAt = (selector, minute) => js((s,m)=>{
        const el = document.querySelector(s);
        if (m === null) el.scrollIntoView({block:'nearest'});
        else el.closest('.dw-timeline-scroll').scrollTop = m - 150;
        const rect = el.getBoundingClientRect();
        return {x:Math.round(rect.left + rect.width / 2),y:Math.round(rect.top + (m ?? rect.height / 2))};
      },selector,minute ?? null);
      const dragPoolTaskTo = async (title, target, preview) => {
        const source = await js(t=>{
          const el = [...document.querySelectorAll('.dw-pool-card-title')].find(e=>e.textContent===t);
          el.scrollIntoView({block:'nearest'});
          const r=el.getBoundingClientRect();
          const x=Math.round(r.left+12), y=Math.round(r.top+r.height/2);
          if (document.elementFromPoint(x,y) !== el) throw Error(`Pool drag source not hit: ${x},${y}: ${document.elementFromPoint(x,y)?.className}`);
          return {x,y};
        },title);
        await mouse('mouseMoved',source,0);
        await mouse('mousePressed',source,1);
        await mouse('mouseMoved',{x:source.x+16,y:source.y},1);
        await mouse('mouseMoved',target,1);
        await wait('!!document.querySelector(".dw-pool-drag-ghost")');
        await wait(preview);
      };
      const dropPoolTask = async (title, selector, preview, date, startMin, minute) => {
        const target = await pointAt(selector,minute);
        await dragPoolTaskTo(title,target,preview);
        await mouse('mouseReleased',target,0);
        await wait(`audit.snap.tasks.find(t=>t.id===${JSON.stringify(title)}).mode === 'timeline'`);
        const {taskId,input} = await evaluate('audit.calls.findLast(x=>x.cmd==="update_task").args');
        assert.deepEqual([taskId,input.mode,input.date,input.startMin,input.duration],[title,'timeline',date,startMin,45]);
        await wait(`![...document.querySelectorAll('.dw-pool-card-title')].some(e=>e.textContent===${JSON.stringify(title)})`);
      };
      const grid = '.dw-timeline-grid';
      const ghost = 'document.querySelector(".dw-grid-ghost")';
      await dragPoolTaskTo('Timeline drop',await pointAt(grid,753),`${ghost}?.textContent.includes('Timeline drop')`);
      await mouse('mouseMoved',{x:10,y:10},1);
      await wait(`!${ghost}`);
      await mouse('mouseReleased',{x:10,y:10},0);
      await wait('!document.querySelector(".dw-pool-drag-ghost")');
      assert.equal(await writes('update_task'),3);
      await dropPoolTask('Timeline drop',grid,`${ghost}?.style.top==='750px' && ${ghost}.style.height==='45px'`,day,750,753);
      const mini = '.dw-minical-cell[data-date="2026-10-02"]';
      await dropPoolTask('Mini calendar drop',mini,`document.querySelector(${JSON.stringify(mini+'.is-drop-over')})`,'2026-10-02',570);
      await byText('.dw-view-switch button','月');
      const month = '.dw-month-cell.is-selected + .dw-month-cell';
      await dropPoolTask('Month drop',month,`document.querySelector('${month}.is-drop-over')`,'2026-10-03',570);
      assert.equal(await writes('update_task'),6);
      assert.equal(JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json','utf8')).app.windows[0].dragDropEnabled,false,
        'Windows Tauri drag-drop interception must be disabled');
      // Verify main window "待安排 / 全天 / 未来" tabs appear left-to-right and follow floating rules
      assert.equal(await js(() => {
        const tabs = [...document.querySelectorAll('.dw-pool-tabs [role=tab]')];
        return tabs.length === 3
          && tabs[0].textContent.includes('待安排')
          && tabs[1].textContent.includes('全天')
          && tabs[2].textContent.includes('未来')
          && tabs[1].getBoundingClientRect().left > tabs[0].getBoundingClientRect().left
          && tabs[2].getBoundingClientRect().left > tabs[1].getBoundingClientRect().left;
      }), true, '待安排 / 全天 / 未来 tabs must appear left-to-right');
      await click('.dw-pool-tabs [role=tab]:nth-child(3)');
      await wait('document.querySelectorAll(".dw-upcoming-row").length === 3');
      assert.equal(await count('.dw-pool-toolbar'), 0);
      assert.deepEqual(await js(() => [...document.querySelectorAll('.dw-upcoming-title')].map(e => e.textContent)), ['Mini calendar drop', 'Month drop', 'send']);
      assert.deepEqual(await js(() => [...document.querySelectorAll('.dw-upcoming-when')].map(e => e.textContent)), ['明天 09:30', '后天 09:30', '2027/1/1 全天']);
      await click('.dw-upcoming-row');
      await wait('document.querySelector(".dw-drawer-right textarea[placeholder=任务标题]")?.value === "Mini calendar drop"');
      await wait('[...document.querySelectorAll(".dw-timeline-grid .dw-event-title")].some(el=>el.textContent === "Mini calendar drop")');
      assert.equal(await writes('update_task'), 6);
      await click('.dw-pool-tabs [role=tab]:nth-child(1)');
      await wait('document.querySelector(".dw-pool-toolbar")');
      log('POOL_DRAG',{timeline:true,miniCalendar:true,monthCalendar:true,upcomingTab:true,cancelWrites:0,pointerDrag:true});
      // Quick capture relative date prefix preview + submit (Beijing today is 2026-10-01 while viewing 2026-10-02 -> 后天 = 2026-10-03)
      await js(()=>document.querySelector('.dw-quick-input').focus());
      await type('后天 14:30 评审接口文档');
      await wait('document.querySelector(".dw-quick-preview")?.textContent.includes("10月3日") && document.querySelector(".dw-quick-preview")?.textContent.includes("14:30")');
      await js(()=>document.querySelector('.dw-quick-form').requestSubmit());
      await wait('audit.snap.tasks.some(t=>t.title==="评审接口文档" && t.date==="2026-10-03" && t.startMin===870 && t.mode==="timeline")');
      log('QUICK_RELATIVE_DATE',{independentOfSelectedDate:true,livePreview:true,timeline:true});
      // Main window pomodoro: TitleBar widget + task block entry + confirmation cancel/confirm + Settings
      await wait('document.querySelector(".dw-tb-pomo-icon-btn")');
      if (await evaluate('!!document.querySelector(".dw-drawer-close")')) await click('.dw-drawer-close');
      await byText('.dw-step-group button','回到今天');
      await wait('[...document.querySelectorAll(".dw-event-title")].some(el=>el.textContent==="Audit initial")');
      await js(() => document.querySelectorAll('.dw-event-block .dw-return-pool-btn.is-pomo')[0].click());
      await wait('document.querySelector(".dw-tb-pomo-wrap[data-status=running] .dw-tb-pomo-badge") && audit.pomodoro.remainingSeconds===1500');
      const firstBoundId = await evaluate('audit.pomodoro.boundTaskId');
      await js(() => {
        const btns = [...document.querySelectorAll('.dw-event-block .dw-return-pool-btn.is-pomo')];
        btns[btns.length - 1].click();
      });
      await wait('document.querySelector(".dw-pomo-confirm")');
      await click('.dw-pomo-confirm button:first-child');
      await wait('!document.querySelector(".dw-pomo-confirm")');
      assert.equal(await evaluate('audit.pomodoro.boundTaskId'), firstBoundId);
      await js(() => {
        const btns = [...document.querySelectorAll('.dw-event-block .dw-return-pool-btn.is-pomo')];
        btns[btns.length - 1].click();
      });
      await wait('document.querySelector(".dw-pomo-confirm")');
      await click('.dw-pomo-confirm button.is-primary');
      await wait('!document.querySelector(".dw-pomo-confirm")');
      assert.notEqual(await evaluate('audit.pomodoro.boundTaskId'), firstBoundId);
      await click('.dw-tb-pomo-icon-btn');
      await wait('document.querySelector(".dw-tb-pomo-icon-btn").ariaPressed==="true"');
      await click('.dw-tb-pomo-icon-btn');
      await wait('document.querySelector(".dw-tb-pomo-icon-btn").ariaPressed==="false"');
      assert.equal(await evaluate('audit.pomodoro.status'),'running');
      await click('button[aria-label="设置"]');
      await wait('document.querySelector(".dw-settings-pomo-block")');
      await click('.dw-settings-pomo-chimes button');
      assert.equal(await evaluate('audit.calls.filter(x=>x.cmd==="play_pomodoro_chime").length'), 1);
      log('MAIN_POMODORO',{oneClickToggle:true,titleBar:true,blockEntry:true,switchConfirm:true,settingsChime:true});

      const pointerOn = async selector => {
        const {x,y} = await js(s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};},selector);
        await rpc('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
        await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      };
      // The picker and the # shortcut must leave the task draft in place until explicit submission.
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('核对收据');
      await pointerOn('.dw-top-capture [aria-label="任务标签"]');
      await wait('document.activeElement.matches(".dw-tag-select-search-input")');
      await pointerOn('.dw-tag-child-add[aria-label*="workshop"]');
      await wait('document.activeElement.value === "workshop/"');
      await type('合规回执');
      await pointerOn('.dw-tag-select-create-btn');
      await wait('document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "核对收据 #合规回执 "');
      assert.equal(await evaluate('audit.snap.tags.find(t=>t.name==="合规回执").parentId'), 'shop');
      await pointerOn('.dw-top-capture [aria-label="任务标签"]');
      await wait('document.activeElement.matches(".dw-tag-select-search-input")');
      await press('Escape');
      await wait('!document.querySelector(".dw-tag-select-menu") && !!document.querySelector(".dw-top-capture .opened")');
      await js(() => { const el=document.querySelector('.dw-quick-input'); el.focus(); el.select(); });
      const beforeTaskWrites = await writes('create_task');
      await type('核对 #报销单');
      await fault('create_tag', true);
      await press('ArrowRight');
      await press('Enter');
      await wait('document.querySelector(".dw-toast.is-error") && document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "核对 #报销单"');
      assert.equal(await evaluate('document.querySelector(".dw-qc-tag-swatch[aria-checked=true]")?.getAttribute("aria-label")'), '靛蓝');
      await fault('create_tag', false);
      const failedTagWrites = await writes('create_tag');
      await defer('create_tag');
      await press('Enter');
      await wait('audit.pending.some(p=>p.cmd==="create_tag")');
      await press('Enter');
      assert.equal(await writes('create_tag'), failedTagWrites + 1);
      await release('create_tag');
      await wait('document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "核对 #报销单 "');
      assert.equal(await writes('create_task'), beforeTaskWrites);
      assert.equal(await evaluate('audit.snap.tags.find(t=>t.name==="报销单").color'), 'indigo');
      await js(() => document.querySelector('.dw-quick-input').select());
      const beforeTagWrites = await writes('create_tag');
      await type('明天 写方案 #新项目');
      await wait('document.querySelector(".dw-qc-new-tag")?.getAttribute("aria-label") === "新建标签「新项目」"');
      assert.equal(await count('.dw-top-capture .commit, .dw-top-capture .is-pending-tag'), 0);
      assert.equal(await count('.dw-top-capture .dw-qc-tag-swatch'), 5);
      assert.equal(await evaluate('document.activeElement.matches(".dw-quick-input")'), true);
      assert.equal(await writes('create_tag'), beforeTagWrites, 'must wait for user confirmation before creating tag');
      assert.equal(await writes('create_task'), beforeTaskWrites, 'must not create task before tag confirmation');
      await press('Escape');
      await wait('!document.querySelector(".dw-top-capture .dw-qc-ac-pop") && document.activeElement.matches(".dw-quick-input")');
      assert.equal(await evaluate('document.querySelector(".dw-quick-input").value'), '明天 写方案 #新项目');
      assert.equal(await writes('create_tag'), beforeTagWrites);
      await press('Enter');
      await wait('document.querySelector(".dw-top-capture .dw-qc-tag-confirm")');
      assert.equal(await evaluate('document.querySelector(".dw-top-capture .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并创建任务');
      await pointerOn('.dw-top-capture .dw-qc-tag-swatch[aria-label="翠绿"]');
      await pointerOn('.dw-top-capture .dw-qc-tag-btn.is-primary');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${beforeTagWrites + 1} && audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 1} && !document.querySelector(".dw-top-capture .composer.opened")`);
      const createdNewTag = await evaluate('audit.snap.tags.find(t=>t.name==="新项目")');
      assert.ok(createdNewTag && createdNewTag.color === 'emerald' && !createdNewTag.parentId);
      const createdNewTagTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(createdNewTagTask.title, '写方案');
      assert.equal(createdNewTagTask.tagId, createdNewTag.id);

      // Direct submit after skipping autocomplete (#parent/child + space + content -> Enter -> Enter creates both tags and task)
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('#直通父/直通子 核对账单');
      assert.equal(await count('.dw-top-capture .dw-qc-ac-pop'), 0);
      await wait('document.querySelector(".dw-quick-preview .dw-fselect-trigger.is-pending-tag")?.textContent?.includes("直通子")');
      await press('Enter');
      await wait('document.activeElement.matches(".dw-top-capture .dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-top-capture .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并创建任务');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === 1 && audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 2} && !document.querySelector(".dw-top-capture .composer.opened")`);
      const directParentTag = await evaluate('audit.snap.tags.find(t=>t.name==="直通父")');
      const directChildTag = await evaluate('audit.snap.tags.find(t=>t.name==="直通子")');
      assert.ok(directParentTag && directChildTag && directChildTag.parentId === directParentTag.id);
      const directTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(directTask.title, '核对账单');
      assert.equal(directTask.tagId, directChildTag.id);

      // Failure recovery: tag created on submit but create_task fails -> replaces token & closes confirm so retry does not recreate tag
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('#容错标签 补单');
      await press('Enter');
      await wait('document.activeElement.matches(".dw-top-capture .dw-qc-tag-btn.is-primary")');
      await fault('create_task', true);
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${beforeTagWrites + 2} && !document.querySelector(".dw-top-capture .dw-qc-tag-confirm") && document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "#容错标签 补单"`);
      assert.equal(await writes('create_task'), beforeTaskWrites + 3);
      await fault('create_task', false);
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 4} && !document.querySelector(".dw-top-capture .composer.opened")`);
      assert.equal(await writes('create_tag'), beforeTagWrites + 2, 'retry after task failure must not recreate tag');
      const retryTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(retryTask.title, '补单');
      assert.equal(retryTask.tagId, await evaluate('audit.snap.tags.find(t=>t.name==="容错标签").id'));

      // Keep as plain text without creating a tag
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('修复 #402 接口超时');
      await press('Enter');
      await wait('document.querySelector(".dw-top-capture .dw-qc-tag-confirm")');
      await click('.dw-top-capture .dw-qc-tag-btn.is-secondary');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 5} && !document.querySelector(".dw-top-capture .composer.opened")`);
      assert.equal(await writes('create_tag'), beforeTagWrites + 2, 'keep-as-text must not create a tag');
      const plainTextTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(plainTextTask.title, '修复 #402 接口超时');
      assert.equal(plainTextTask.tagId, '');

      // Tag-only input creates the tag and keeps the input open for typing a title (both AC insert and submit with trailing space)
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('#仅建标签');
      await wait('document.querySelector(".dw-top-capture .dw-qc-new-tag.is-active")');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${beforeTagWrites + 3}`);
      await wait('!document.querySelector(".dw-top-capture .dw-qc-tag-confirm") && document.querySelector(".dw-quick-input").value === "#仅建标签 "');
      assert.equal(await writes('create_task'), beforeTaskWrites + 5, 'tag-only creation must not submit an empty task');
      await js(() => {
        const el = document.querySelector('.dw-quick-input');
        el.focus();
        el.setSelectionRange(0, el.value.length);
      });
      await press('Backspace');
      await type('#仅建提交 ');
      assert.equal(await count('.dw-top-capture .dw-qc-ac-pop'), 0);
      await press('Enter');
      await wait('document.activeElement.matches(".dw-top-capture .dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-top-capture .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并继续输入');
      assert.equal(await count('.dw-top-capture .dw-qc-tag-btn.is-secondary'), 1);
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${beforeTagWrites + 4} && !document.querySelector(".dw-top-capture .dw-qc-tag-confirm") && document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "#仅建提交 "`);
      assert.equal(await writes('create_task'), beforeTaskWrites + 5, 'tag-only submit must still return to draft without creating an empty task');
      await press('Escape');
      await wait('!document.querySelector(".dw-top-capture .composer.opened")');

      // Hierarchical 2nd-level tag creation under existing top-level tag (#workshop/联调子项)
      await js(() => {
        const el = document.querySelector('.dw-quick-input');
        el.focus();
        el.setSelectionRange(0, el.value.length);
      });
      await press('Backspace');
      await wait('document.querySelector(".dw-quick-input").value === ""');
      await type('接口联调 #workshop/');
      assert.equal(await count('.dw-top-capture .rules'), 0);
      await type('联调子项');
      await wait('document.querySelector(".dw-top-capture .dw-qc-tag-confirm-inherit")?.textContent?.includes("沿用父标签颜色")');
      assert.equal(await evaluate('document.querySelector(".dw-qc-tag-confirm-name").textContent'), 'workshop / 联调子项');
      assert.equal(await count('.dw-top-capture .dw-qc-tag-swatch'), 0, 'sub-tag must inherit parent color');
      await pointerOn('.dw-top-capture .dw-qc-new-tag');
      await wait('document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "接口联调 #联调子项 "');
      assert.equal(await writes('create_task'), beforeTaskWrites + 5);
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${beforeTagWrites + 5} && audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 6}`);
      const createdSubTag = await evaluate('audit.snap.tags.find(t=>t.name==="联调子项")');
      assert.ok(createdSubTag && createdSubTag.parentId === 'shop' && createdSubTag.color === 'rose');
      const createdSubTagTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(createdSubTagTask.title, '接口联调');
      assert.equal(createdSubTagTask.tagId, createdSubTag.id);

      // ArrowDown / ArrowUp navigates through existing items onto the footer "+ 新建标签" option (#work -> workshop, workshop/合规回执, workshop/联调子项, + 新建标签「work」)
      await wait('!document.querySelector(".dw-top-capture .composer.opened")');
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('#work');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("workshop") && document.querySelector(".dw-qc-ac-create-foot .dw-qc-new-tag")?.getAttribute("aria-label")?.includes("新建标签「work」")');
      await press('ArrowDown');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("合规回执")');
      await press('ArrowDown');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("联调子项")');
      await press('ArrowDown');
      await wait('document.querySelector(".dw-qc-ac-create-foot .dw-qc-new-tag.is-active")');
      await press('ArrowUp');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("联调子项")');
      await press('ArrowUp');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("合规回执")');
      await press('ArrowUp');
      await wait('document.querySelector(".dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("#workshop")');
      await press('ArrowUp');
      await wait('document.querySelector(".dw-qc-ac-create-foot .dw-qc-new-tag.is-active")');
      await press('ArrowRight');
      assert.equal(await writes('create_tag'), beforeTagWrites + 5, 'choosing a color alone must not create a tag');
      await press('Escape');
      await wait('!document.querySelector(".dw-top-capture .dw-qc-ac-pop") && document.activeElement.matches(".dw-quick-input")');
      await press('Escape');
      await wait('!document.querySelector(".dw-top-capture .composer.opened")');
      await js(() => {
        const el = document.querySelector('.dw-quick-input');
        el.focus();
        el.select();
      });
      await type('拟定 #周报草稿');
      await wait('document.querySelector(".dw-qc-new-tag.is-active")');
      const selectedColor = () => evaluate(`document.querySelector('.dw-qc-tag-swatch[aria-checked=true]')?.getAttribute("aria-label")`);
      await press('ArrowLeft');
      assert.equal(await selectedColor(), '玫红');
      await press('ArrowRight');
      assert.equal(await selectedColor(), '蓝色');
      await press('ArrowRight');
      assert.equal(await selectedColor(), '靛蓝');
      assert.equal(await evaluate('document.activeElement.matches(".dw-quick-input")'), true);
      assert.ok(await js(() => {
        const dot = document.querySelector('.dw-qc-tag-confirm-name .dw-qc-ac-dot');
        const swatch = document.querySelector('.dw-qc-tag-swatch[aria-checked=true] > span');
        return getComputedStyle(dot).backgroundColor === getComputedStyle(swatch).backgroundColor;
      }));
      assert.equal(await writes('create_tag'), beforeTagWrites + 5);
      await press('Enter');
      await wait('document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "拟定 #周报草稿 "');
      assert.equal(await writes('create_task'), beforeTaskWrites + 6);
      assert.equal(await evaluate('audit.snap.tags.find(t=>t.name==="周报草稿").color'), 'indigo');
      await type('第一版');
      await pointerOn('.dw-top-capture button.commit');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 7}`);
      assert.equal(await writes('create_tag'), beforeTagWrites + 6);
      assert.equal(await evaluate('audit.snap.tasks.at(-1).title'), '拟定 第一版');
      assert.equal(await evaluate('audit.snap.tasks.at(-1).tagId'), await evaluate('audit.snap.tags.find(t=>t.name==="周报草稿").id'));
      await wait('!document.querySelector(".dw-top-capture .composer.opened")');
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('整理需求 #新项目组/原型评审');
      await wait('document.querySelector(".dw-qc-new-tag")?.textContent === "新建两级标签"');
      await press('ArrowLeft');
      await press('Escape');
      await wait('document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "整理需求 #新项目组/原型评审"');
      assert.equal(await writes('create_tag_pair'), 1);
      await press('Enter');
      await wait('document.activeElement.matches(".dw-top-capture .dw-qc-tag-btn.is-primary")');
      await fault('create_tag_pair',true);
      await press('ArrowLeft');
      await press('Enter');
      await wait('audit.calls.filter(x=>x.cmd==="create_tag_pair").length === 2 && document.querySelector(".dw-top-capture .dw-qc-tag-btn.is-primary:enabled")');
      assert.equal(await evaluate('document.querySelector(".dw-quick-input").value'), '整理需求 #新项目组/原型评审');
      assert.equal(await evaluate('audit.snap.tags.some(t=>t.name==="新项目组" || t.name==="原型评审")'), false);
      assert.equal(await writes('create_task'), beforeTaskWrites + 7);
      await fault('create_tag_pair',false);
      await pointerOn('.dw-top-capture .dw-qc-tag-btn.is-primary');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === 3 && audit.calls.filter(x=>x.cmd==="create_task").length === ${beforeTaskWrites + 8} && !document.querySelector(".dw-top-capture .composer.opened")`);
      assert.deepEqual(await evaluate('audit.calls.findLast(x=>x.cmd==="create_tag_pair").args'), {parentName:'新项目组',name:'原型评审',color:'rose'});
      assert.equal(await evaluate('audit.snap.tasks.at(-1).tagId'),await evaluate('audit.snap.tags.find(t=>t.name==="原型评审").id'));
      assert.equal(await evaluate('audit.snap.tasks.at(-1).title'), '整理需求');
      log('QUICK_NEW_TAG_CONFIRM',{createPair:true,directSubmitPair:true,taskFailRetry:true,pairRetry:true,cancelEscape:true,createWithColor:true,keepPlainText:true,tagOnly:true,tagOnlySubmit:true,subTagInherit:true,arrowFooterSelect:true,colorArrows:true,resumeTyping:true});

      // 1) Quick capture #parent#child creation (both new + existing parent & new child)
      const hashPairBeforePairs = await writes('create_tag_pair');
      const hashPairBeforeTags = await writes('create_tag');
      const hashPairBeforeTasks = await writes('create_task');
      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('对账 #账务一级#账务二级');
      await wait('document.querySelector(".dw-qc-new-tag")?.getAttribute("aria-label") === "同时新建两级标签「账务一级 / 账务二级」"');
      await pointerOn('.dw-top-capture .dw-qc-tag-swatch[aria-label="琥珀"]');
      await pointerOn('.dw-top-capture .dw-qc-new-tag');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === ${hashPairBeforePairs + 1} && document.activeElement.matches(".dw-quick-input") && document.activeElement.value === "对账 #账务二级 "`);
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 1} && !document.querySelector(".dw-top-capture .composer.opened")`);
      const hashParent = await evaluate('audit.snap.tags.find(t=>t.name==="账务一级")');
      const hashChild = await evaluate('audit.snap.tags.find(t=>t.name==="账务二级")');
      assert.ok(hashParent && hashParent.color === 'amber' && hashChild && hashChild.parentId === hashParent.id && hashChild.color === 'amber');
      const hashPairTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(hashPairTask.title, '对账');
      assert.equal(hashPairTask.tagId, hashChild.id);

      await js(() => document.querySelector('.dw-quick-input').focus());
      await type('核票 #账务一级#账务子二');
      await wait('document.querySelector(".dw-qc-new-tag")?.getAttribute("aria-label")?.includes("新建二级标签「账务一级 / 账务子二」")');
      await press('Escape');
      await wait('!document.querySelector(".dw-top-capture .dw-qc-ac-pop")');
      await press('Enter');
      await wait('document.querySelector(".dw-top-capture .dw-qc-tag-confirm-inherit")?.textContent?.includes("沿用一级标签的颜色")');
      await wait('document.activeElement.matches(".dw-top-capture .dw-qc-tag-btn.is-primary")');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${hashPairBeforeTags + 1} && audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 2} && !document.querySelector(".dw-top-capture .composer.opened")`);
      const hashSub2 = await evaluate('audit.snap.tags.find(t=>t.name==="账务子二")');
      assert.ok(hashSub2 && hashSub2.parentId === hashParent.id && hashSub2.color === 'amber');
      assert.equal(await evaluate('audit.snap.tasks.at(-1).title'), '核票');
      assert.equal(await evaluate('audit.snap.tasks.at(-1).tagId'), hashSub2.id);

      // 2) Timeline double-click & drag-select: live tag & priority syntax (no date/time hijacking) + tag-box creation (Day + Week)
      await click('button[aria-label="日程"]');
      await byText('.dw-view-switch button', '日');
      await wait('document.querySelector(".dw-timeline-grid")');
      const slotClickPt = await js(() => {
        const grid = document.querySelector('.dw-timeline-grid');
        grid.closest('.dw-timeline-scroll').scrollTop = 780;
        const r = grid.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + 840) }; // 14:00
      });
      await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', ...slotClickPt, button: 'left', buttons: 1, clickCount: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', ...slotClickPt, button: 'left', clickCount: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', ...slotClickPt, button: 'left', buttons: 1, clickCount: 2 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', ...slotClickPt, button: 'left', clickCount: 2 });
      await wait('document.activeElement?.closest(".dw-inline-create")');
      await type('明天 15:00 接口联调 高优 #账务一级#账务二级');
      await wait('document.querySelector(\'.dw-inline-create [aria-label="任务标签"]\')?.textContent?.includes("账务二级")');
      await wait('document.querySelector(\'.dw-inline-create [aria-label="优先级"]\')?.textContent?.includes("P1")');
      await wait('document.querySelector(".dw-grid-ghost-title")?.textContent === "明天 15:00 接口联调" && document.querySelector(".dw-grid-ghost.ev-amber .dw-prio-badge.is-p1")');
      // Open tag box inside timeline popover, check no nested input border, and create #parent#child tag directly
      await click('.dw-inline-create [aria-label="任务标签"]');
      await wait('document.activeElement?.matches(".dw-tag-select-search-input")');
      const tagInputStyle = await js(() => {
        const s = getComputedStyle(document.querySelector('.dw-tag-select-search-input'));
        return { borderTopWidth: s.borderTopWidth, bg: s.backgroundColor };
      });
      assert.equal(tagInputStyle.borderTopWidth, '0px');
      assert.equal(tagInputStyle.bg, 'rgba(0, 0, 0, 0)');
      await type('轴内父#轴内子');
      await wait('document.querySelector(".dw-tag-select-create-btn")?.textContent?.includes("同时新建两级标签「轴内父 / 轴内子」")');
      await pointerOn('.dw-tag-select-swatch[aria-label="翠绿"]');
      await click('.dw-tag-select-create-btn');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === ${hashPairBeforePairs + 2} && !document.querySelector(".dw-tag-select-menu")`);
      await wait('document.querySelector(\'.dw-inline-create [aria-label="任务标签"]\')?.textContent?.includes("轴内子") && document.querySelector(".dw-grid-ghost.ev-emerald")');
      assert.equal(await evaluate('document.querySelector(".dw-inline-create input").value'), '明天 15:00 接口联调 高优');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 3} && !document.querySelector(".dw-inline-create")`);
      const inlineCreatedTag = await evaluate('audit.snap.tags.find(t=>t.name==="轴内子")');
      const inlineClickTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(inlineClickTask.title, '明天 15:00 接口联调');
      assert.equal(inlineClickTask.priority, 'P1');
      assert.equal(inlineClickTask.tagId, inlineCreatedTag.id);
      assert.equal(inlineClickTask.startMin, 840);
      assert.equal(inlineClickTask.date, '2026-10-01');

      // Drag-select on DayTimeline: verify # autocomplete omits #全天 and creates tag pair on submit
      const dragFrom = await js(() => {
        const grid = document.querySelector('.dw-timeline-grid');
        grid.closest('.dw-timeline-scroll').scrollTop = 900;
        const r = grid.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + 962) }; // 16:00
      });
      await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', ...dragFrom, button: 'left', buttons: 1, clickCount: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragFrom.x, y: dragFrom.y + 45, buttons: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragFrom.x, y: dragFrom.y + 45, button: 'left', clickCount: 1 });
      await wait('document.activeElement?.closest(".dw-inline-create")');
      await type('框选复盘 #');
      await wait('document.querySelector(".dw-inline-create .dw-qc-ac-pop")');
      assert.equal(await evaluate('[...document.querySelectorAll(".dw-inline-create .dw-qc-ac-item")].some(el=>el.textContent.includes("全天"))'), false, 'timeline autocomplete must omit #全天');
      await type('框选父#框选子');
      await wait('document.querySelector(".dw-inline-create .dw-qc-new-tag.is-active")');
      await type(' 中优');
      await press('Enter');
      await wait('document.querySelector(".dw-inline-create .dw-qc-tag-confirm-name")?.textContent === "#框选父 / 框选子" && document.activeElement?.matches(".dw-inline-create .dw-qc-tag-btn.is-primary")');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === ${hashPairBeforePairs + 3} && audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 4} && !document.querySelector(".dw-inline-create")`);
      const dragSelectTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(dragSelectTask.title, '框选复盘');
      assert.equal(dragSelectTask.priority, 'P2');
      assert.equal(dragSelectTask.tagId, await evaluate('audit.snap.tags.find(t=>t.name==="框选子").id'));
      assert.equal(dragSelectTask.startMin, 960);

      // WeekView inline create: live tag & priority syntax + ghost update
      await byText('.dw-view-switch button', '周');
      await wait('document.querySelector("[data-week-col=\\"2026-10-01\\"]")');
      const wkSlotPt = await js(() => {
        const col = document.querySelector('[data-week-col="2026-10-01"]');
        col.closest('.dw-week-scroll').scrollTop = 660;
        const r = col.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + 720) }; // 12:00
      });
      await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', ...wkSlotPt, button: 'left', buttons: 1, clickCount: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', ...wkSlotPt, button: 'left', clickCount: 1 });
      await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', ...wkSlotPt, button: 'left', buttons: 1, clickCount: 2 });
      await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', ...wkSlotPt, button: 'left', clickCount: 2 });
      await wait('document.activeElement?.closest(".dw-wk-inline-create")');
      await type('周视图联调 高优 #轴内子');
      await wait('document.querySelector(\'.dw-wk-inline-create [aria-label="任务标签"]\')?.textContent?.includes("轴内子") && document.querySelector(\'.dw-wk-inline-create [aria-label="优先级"]\')?.textContent?.includes("P1")');
      await wait('document.querySelector(".dw-wk-ghost.is-inline.ev-emerald .dw-wk-ghost-title")?.textContent === "周视图联调" && document.querySelector(".dw-wk-ghost.is-inline .dw-wk-prio-dot.is-p1")');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 5} && !document.querySelector(".dw-wk-inline-create")`);
      assert.equal(await evaluate('audit.snap.tasks.at(-1).title'), '周视图联调');
      assert.equal(await evaluate('audit.snap.tasks.at(-1).tagId'), inlineCreatedTag.id);
      assert.equal(await evaluate('audit.snap.tasks.at(-1).priority'), 'P1');

      // 3) Top detailed CreateModal: full quick syntax live sync + modal-contained Tag Box creation + quick #parent#child confirm
      await click('.dw-quick-detail-btn');
      await wait('document.activeElement?.placeholder?.includes("标题")');
      await type('明天 下午4点 季度评审 半小时 高优 #账务二级');
      await wait('document.querySelector(\'.dw-modal [aria-label="安排方式"]\')?.textContent?.includes("固定时段")');
      await wait('document.querySelector(\'.dw-modal [aria-label="任务标签"]\')?.textContent?.includes("账务二级")');
      await wait('document.querySelector(\'.dw-modal [aria-label="优先级"]\')?.textContent?.includes("P1")');
      await wait('document.querySelector(\'.dw-modal [aria-label="目标日期"]\')?.textContent?.includes("2026-10-02")');
      assert.equal(await evaluate('document.querySelector(".dw-modal-quick-title")?.textContent'), '季度评审');
      assert.equal(await evaluate('document.querySelector(".dw-modal .dw-time-field-input")?.value'), '16:00');
      assert.equal(await evaluate('document.querySelector(".dw-modal .dw-dur-quick-btn.is-accent")?.textContent?.trim()'), '30m');
      // Tag Box inside modal: portal containment, layered Escape, and inline 2-level tag creation
      await click('.dw-modal [aria-label="任务标签"]');
      await wait('document.querySelector(".dw-modal .dw-tag-select-menu") && document.activeElement?.matches(".dw-tag-select-search-input")');
      await press('Escape');
      await wait('!document.querySelector(".dw-tag-select-menu") && !!document.querySelector(".dw-modal") && document.activeElement?.getAttribute("aria-label") === "任务标签"');
      await click('.dw-modal [aria-label="任务标签"]');
      await wait('document.activeElement?.matches(".dw-tag-select-search-input")');
      await type('弹窗父#弹窗子');
      await wait('document.querySelector(".dw-modal .dw-tag-select-swatch[aria-label=\\"玫红\\"]") && document.querySelector(".dw-modal .dw-tag-select-create-btn")');
      await pointerOn('.dw-modal .dw-tag-select-swatch[aria-label="玫红"]');
      await click('.dw-modal .dw-tag-select-create-btn');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === ${hashPairBeforePairs + 4} && !document.querySelector(".dw-tag-select-menu")`);
      await wait('document.querySelector(\'.dw-modal [aria-label="任务标签"]\')?.textContent?.includes("弹窗子")');
      await click('.dw-modal button[type=submit]');
      await wait(`audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 6} && !document.querySelector(".dw-modal")`);
      const modalTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(modalTask.title, '季度评审');
      assert.equal(modalTask.mode, 'timeline');
      assert.equal(modalTask.date, '2026-10-02');
      assert.equal(modalTask.startMin, 960);
      assert.equal(modalTask.duration, 30);
      assert.equal(modalTask.priority, 'P1');
      assert.equal(modalTask.tagId, await evaluate('audit.snap.tags.find(t=>t.name==="弹窗子").id'));

      // CreateModal direct quick #parent#child submit with confirmation + layered Escape + single active CTA
      await click('.dw-quick-detail-btn');
      await wait('document.activeElement?.placeholder?.includes("标题")');
      await type('全天 发版检查 #新弹窗父#新弹窗子');
      await wait('document.querySelector(".dw-modal .dw-qc-new-tag")?.getAttribute("aria-label")?.includes("同时新建两级标签")');
      assert.equal(await count('.dw-modal .dw-modal-quick-preview .is-pending-tag'), 0);
      await wait('document.querySelector(\'.dw-modal [aria-label="任务标签"].is-pending-tag\')?.textContent?.includes("待新建")');
      await press('Escape');
      await wait('!document.querySelector(".dw-modal .dw-qc-ac-pop") && !!document.querySelector(".dw-modal")');
      await press('Enter');
      await wait('document.querySelector(".dw-modal .dw-qc-tag-confirm-name")?.textContent === "#新弹窗父 / 新弹窗子" && document.activeElement?.matches(".dw-modal .dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-modal .dw-modal-footer button[type=submit]")?.disabled'), true, 'modal footer primary CTA must be disabled while tag confirm is active');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === ${hashPairBeforePairs + 5} && audit.calls.filter(x=>x.cmd==="create_task").length === ${hashPairBeforeTasks + 7} && !document.querySelector(".dw-modal")`);
      const modalQuickPairTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(modalQuickPairTask.title, '发版检查');
      assert.equal(modalQuickPairTask.mode, 'flex');
      assert.equal(modalQuickPairTask.tagId, await evaluate('audit.snap.tags.find(t=>t.name==="新弹窗子").id'));
      log('QUICK_SYNTAX_AND_TAG_BOX', { quickHashPair: true, quickHashSub: true, dayClickLive: true, dayDragSelect: true, weekInlineLive: true, tagBoxCreate: true, modalQuickSync: true, modalTagBoxCreate: true, modalQuickPair: true });

      await rpc('Emulation.setFocusEmulationEnabled',{enabled:true});
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?window=floating&capsule`});
      const capInput = '.dw-fl-cap-quick input';
      const submit = '.dw-fl-cap-quick button[type=submit]';
      const resize = 'set_floating_capsule_quick_open';
      const lastHold = 'audit.calls.filter(x=>x.cmd==="set_floating_dock_hold").at(-1)?.args.hold';
      const focused = `document.activeElement.matches(${JSON.stringify(capInput)})`;
      await wait('document.querySelector(".dw-fl-capsule") && [...audit.events.values()].includes("floating-quick-capture") && [...audit.events.values()].includes("floating-quick-capture-dismiss")');
      const hotkey = async () => {
        await js(()=>audit.emit('floating-quick-capture'));
        await wait(`${focused} && ${lastHold} === true`);
      };
      const closed = () => wait(`document.querySelector('.dw-fl-capsule') && !document.querySelector('.dw-fl-cap-quick') && ${lastHold} === false`);
      const closes = () => evaluate(`audit.calls.filter(x=>x.cmd===${JSON.stringify(resize)} && x.args.open===false).length`);
      await hotkey();
      await type('Retained quick draft');
      await js(()=>audit.emit('floating-quick-capture-dismiss'));
      await closed();
      assert.equal(await closes(),0,'backend hotkey dismiss must not issue redundant capsule shrink IPC');
      await js(()=>{audit.emit('floating-quick-capture');audit.emit('floating-quick-capture-dismiss');});
      await closed();
      await pause(70);
      assert.equal(await evaluate(focused),false,'late focus must not resurrect hotkey-dismissed quick capture');
      assert.equal(await closes(),0,'rapid hotkey open+dismiss must not issue redundant capsule shrink IPC');
      await hotkey();
      assert.equal(await evaluate('document.activeElement.value'),'Retained quick draft');
      await js(sel=>document.querySelector(sel).focus(),submit);
      await wait(`document.activeElement.matches(${JSON.stringify(submit)}) && ${lastHold} === true`);
      await js(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('blur'));});
      await closed();
      assert.equal(await closes(),1,'repeated blur must shrink native capsule only once');
      assert.equal(await writes('set_floating_visible'),0,'blur must not hide the whole window');
      const openMore = async () => {
        await pointerOn('.dw-fl-capsule button[aria-label="浮窗设置"]');
        await wait('document.querySelector(".dw-fl-popover") && audit.calls.filter(x=>x.cmd==="set_floating_capsule_quick_open").at(-1)?.args.menu');
      };
      await pointerOn('.dw-fl-capsule button[aria-label="快速记录"]');
      await wait(`${focused} && document.activeElement.value === 'Retained quick draft'`);
      await pointerOn('.dw-fl-cap-time');
      await closed();
      assert.equal(await closes(),2);
      await js(()=>{audit.emit('floating-quick-capture');window.dispatchEvent(new Event('blur'));});
      await closed();
      await wait(`audit.calls.filter(x=>x.cmd===${JSON.stringify(resize)} && x.args.open===false).length === 3`);
      await pause(70);
      assert.equal(await evaluate(focused),false,'late focus must not resurrect closed quick capture');
      await hotkey();
      assert.equal(await evaluate('document.activeElement.value'),'Retained quick draft');
      await js(sel=>document.querySelector(sel).focus(),submit);
      await press('Escape');
      await closed();
      await hotkey();
      assert.equal(await evaluate('document.activeElement.value'),'');
      await openMore();
      assert.equal(await count('.dw-fl-popover button[aria-label="隐藏桌面浮窗"]'),0);
      await pointerOn('.dw-fl-cap-time');
      await closed();
      assert.equal(await writes('set_floating_visible'),0);
      assert.equal(await closes(),6,'quick input and its replacement menu must both shrink when closed');
      assert.equal(await writes('create_task'),0);
      await hotkey();
      await type('Capsule click task');
      await pointerByText(submit,'入库');
      await closed();
      assert.equal(await writes('create_task'),1);
      await hotkey();
      await type('Capsule enter task');
      await press('Enter');
      await closed();
      assert.deepEqual(await evaluate('audit.calls.filter(x=>x.cmd==="create_task").map(x=>x.args.input.title)'),['Capsule click task','Capsule enter task']);
      assert.equal(await closes(),8);
      await js(()=>audit.emit('floating-state-updated',{view:'today',lastExpandedView:'today',visible:true,layer:'top',theme:'light',opacity:16,hoverClarify:true,locked:false,edgeSnap:true,dockedEdge:'left',dockCollapsed:false,shortcut:'Alt+Shift+Space',launchOnStart:true}));
      await wait('document.querySelector(".dw-fl-quick-input")');
      await js(()=>audit.emit('floating-quick-capture'));
      await wait(`document.activeElement.matches('.dw-fl-quick-input') && ${lastHold} === true`);
      await js(()=>audit.emit('floating-state-updated',{view:'today',lastExpandedView:'today',visible:true,layer:'top',theme:'light',opacity:16,hoverClarify:true,locked:false,edgeSnap:true,dockedEdge:'left',dockCollapsed:true,shortcut:'Alt+Shift+Space',launchOnStart:true}));
      await wait(`!document.activeElement.matches('.dw-fl-quick-input') && ${lastHold} === false`);
      log('CAPSULE_QUICK_DISMISSAL',{autoFocus:true,hotkeyDismiss:true,dockCollapseBlur:true,windowBlur:true,outsideClick:true,focusRace:true,draft:true,tab:true,escape:true,noHideAction:true,clickSubmit:true,enterSubmit:true});

      // Floating capsule & today quick capture new-tag confirmation
      await rpc('Emulation.setDeviceMetricsOverride',{width:364,height:308,deviceScaleFactor:1,mobile:false});
      await js(()=>audit.emit('floating-state-updated',{view:'capsule',lastExpandedView:'today',visible:true,layer:'top',theme:'light',opacity:16,hoverClarify:true,locked:false,edgeSnap:true,dockedEdge:'right',dockCollapsed:false,shortcut:'Alt+Shift+Space',launchOnStart:true}));
      await wait('document.querySelector(".dw-fl-root[data-view=\\"capsule\\"]")');
      const flTagBefore = await writes('create_tag');
      const flTaskBefore = await writes('create_task');
      await hotkey();
      await type('胶囊任务 #');
      await wait('document.querySelector(".dw-fl-cap-quick .dw-qc-tag-tip")');
      const checkCapMenu = async () => {
        const box = await js(() => {
          const menu = document.querySelector('.dw-fl-cap-quick .dw-qc-ac-pop');
          const rect = menu.getBoundingClientRect();
          const foot = menu.querySelector('.dw-qc-ac-create-foot')?.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, footBottom: foot?.bottom, height: innerHeight };
        });
        assert.ok(box.bottom <= box.height && box.top >= 0 && (!box.footBottom || box.footBottom <= box.bottom), JSON.stringify(box));
      };
      await checkCapMenu();
      await type('wo');
      await wait('document.querySelector(".dw-fl-cap-quick .dw-qc-ac-create-foot")');
      await checkCapMenu();
      await press('Backspace');
      await press('Backspace');
      await type('胶囊新签');
      await wait('document.querySelector(".dw-fl-cap-quick .dw-qc-new-tag")');
      await checkCapMenu();
      await wait(`audit.calls.filter(x=>x.cmd===${JSON.stringify(resize)}).at(-1)?.args.menu === true && ${lastHold} === true`);
      assert.equal(await writes('create_tag'), flTagBefore);
      assert.equal(await writes('create_task'), flTaskBefore);
      await press('Escape');
      await wait(`!document.querySelector(".dw-fl-cap-quick .dw-qc-ac-pop") && ${focused}`);
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(capInput)}).value`), '胶囊任务 #胶囊新签');
      await press('Enter');
      await wait('document.querySelector(".dw-fl-cap-quick .dw-qc-tag-confirm") && document.activeElement.matches(".dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-fl-cap-quick .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并创建任务');
      await press('Enter');
      await closed();
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${flTagBefore + 1} && audit.calls.filter(x=>x.cmd==="create_task").length === ${flTaskBefore + 1}`);
      const capTag = await evaluate('audit.snap.tags.find(t=>t.name==="胶囊新签")');
      const capTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.ok(capTag && capTask.title === '胶囊任务' && capTask.tagId === capTag.id);

      // Capsule direct submit after skipping autocomplete (#parent/child + space + content)
      await hotkey();
      await type('#胶囊父/胶囊子 胶囊直通');
      assert.equal(await count('.dw-fl-cap-quick .dw-qc-ac-pop'), 0);
      await press('Enter');
      await wait('document.querySelector(".dw-fl-cap-quick .dw-qc-tag-confirm") && document.activeElement.matches(".dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-fl-cap-quick .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并创建任务');
      await press('Enter');
      await closed();
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === 1 && audit.calls.filter(x=>x.cmd==="create_task").length === ${flTaskBefore + 2}`);
      const capPairChild = await evaluate('audit.snap.tags.find(t=>t.name==="胶囊子")');
      const capPairTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.ok(capPairChild && capPairTask.title === '胶囊直通' && capPairTask.tagId === capPairChild.id);

      await rpc('Emulation.setDeviceMetricsOverride',{width:364,height:480,deviceScaleFactor:1,mobile:false});
      await js(()=>audit.emit('floating-state-updated',{view:'today',lastExpandedView:'today',visible:true,layer:'top',theme:'dark',opacity:16,hoverClarify:true,locked:false,edgeSnap:true,dockedEdge:'left',dockCollapsed:false,shortcut:'Alt+Shift+Space',launchOnStart:true}));
      await wait('document.documentElement.dataset.theme==="dark" && document.querySelector(".dw-fl-quick-input")');
      await js(()=>document.querySelector('.dw-fl-quick-input').focus());
      await type('浮窗事项 #浮窗暗签');
      await wait('document.querySelector(".dw-fl-quick-wrap .dw-qc-ac-pop.is-top")');
      const flConfirmGeom = await js(() => {
        const box = document.querySelector('.dw-fl-quick-wrap .dw-qc-ac-pop.is-top').getBoundingClientRect();
        const btns = [...document.querySelectorAll('.dw-fl-quick-wrap .dw-qc-ac-create-foot button')].map(b => {
          const r = b.getBoundingClientRect();
          return { text: b.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
        });
        return { innerWidth, innerHeight, box: { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width), height: Math.round(box.height) }, btns };
      });
      assert.ok(
        flConfirmGeom.box.left >= 0 && flConfirmGeom.box.right <= flConfirmGeom.innerWidth
          && flConfirmGeom.box.top >= 0 && flConfirmGeom.box.bottom <= flConfirmGeom.innerHeight
          && flConfirmGeom.btns.length === 6
          && flConfirmGeom.btns.every(r => r.width > 20 && r.height > 18 && r.right <= flConfirmGeom.box.right + 1),
        `floating dark confirm bar must fit within viewport without clipping: ${JSON.stringify(flConfirmGeom)}`,
      );
      await wait('document.activeElement.matches(".dw-fl-quick-input")');
      await press('ArrowRight');
      await press('ArrowRight');
      assert.equal(await selectedColor(), '翠绿');
      await press('Enter');
      await wait('document.activeElement.matches(".dw-fl-quick-input") && document.activeElement.value === "浮窗事项 #浮窗暗签 "');
      assert.equal(await writes('create_task'), flTaskBefore + 2);
      await type('补充');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${flTagBefore + 2} && audit.calls.filter(x=>x.cmd==="create_task").length === ${flTaskBefore + 3}`);
      const flTag = await evaluate('audit.snap.tags.find(t=>t.name==="浮窗暗签")');
      const flTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.ok(flTag?.color === 'emerald' && flTask.title === '浮窗事项 补充' && flTask.tagId === flTag.id);

      // Floating today dark submit flow (3 buttons fit within 364px and Enter creates tag + task in one step)
      await js(()=>document.querySelector('.dw-fl-quick-input').focus());
      await type('#浮窗直通 暗色提交');
      await press('Enter');
      await wait('document.querySelector(".dw-fl-quick-wrap .dw-qc-tag-confirm.is-top") && document.activeElement.matches(".dw-fl-quick-wrap .dw-qc-tag-btn.is-primary")');
      const flSubmitGeom = await js(() => {
        const box = document.querySelector('.dw-fl-quick-wrap .dw-qc-tag-confirm.is-top').getBoundingClientRect();
        const btns = [...document.querySelectorAll('.dw-fl-quick-wrap .dw-qc-tag-btn')].map(b => {
          const r = b.getBoundingClientRect();
          return { text: b.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
        });
        return { innerWidth, innerHeight, box: { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width), height: Math.round(box.height) }, btns };
      });
      assert.ok(
        flSubmitGeom.box.left >= 0 && flSubmitGeom.box.right <= flSubmitGeom.innerWidth
          && flSubmitGeom.box.top >= 0 && flSubmitGeom.box.bottom <= flSubmitGeom.innerHeight
          && flSubmitGeom.btns.length === 3
          && flSubmitGeom.btns.at(-1).text === '新建并创建任务'
          && flSubmitGeom.btns.every(r => r.width > 20 && r.height > 18 && r.right <= flSubmitGeom.box.right + 1),
        `floating dark submit confirm bar (3 buttons) must fit within viewport without clipping: ${JSON.stringify(flSubmitGeom)}`,
      );
      await press('ArrowRight');
      assert.equal(await selectedColor(), '靛蓝');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag").length === ${flTagBefore + 3} && audit.calls.filter(x=>x.cmd==="create_task").length === ${flTaskBefore + 4} && !document.querySelector(".dw-fl-quick-wrap .dw-qc-tag-confirm")`);
      const flDirectTag = await evaluate('audit.snap.tags.find(t=>t.name==="浮窗直通")');
      const flDirectTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.ok(flDirectTag?.color === 'indigo' && flDirectTask.title === '暗色提交' && flDirectTask.tagId === flDirectTag.id);

      // Floating quick capture: ArrowDown selects footer "+ 新建标签" when partial tag matches (#浮窗 -> #浮窗暗签, #浮窗直通 + 新建标签「浮窗」)
      await js(()=>document.querySelector('.dw-fl-quick-input').focus());
      await type('#浮窗');
      await wait('document.querySelector(".dw-fl-quick-wrap .dw-qc-ac-list .dw-qc-ac-item.is-active")?.textContent?.includes("浮窗暗签") && document.querySelector(".dw-fl-quick-wrap .dw-qc-ac-create-foot .dw-qc-new-tag")?.getAttribute("aria-label")?.includes("新建标签「浮窗」")');
      await press('ArrowDown');
      await press('ArrowDown');
      await wait('document.querySelector(".dw-fl-quick-wrap .dw-qc-ac-create-foot .dw-qc-new-tag.is-active")');
      await wait('document.querySelector(".dw-fl-quick-wrap .dw-qc-tag-confirm-name")?.textContent === "浮窗"');
      await press('Escape');
      await wait('!document.querySelector(".dw-fl-quick-wrap .dw-qc-ac-pop") && document.activeElement.matches(".dw-fl-quick-input")');
      await press('Escape');
      await wait('document.querySelector(".dw-fl-quick-input").value === ""');
      await rpc('Emulation.setDeviceMetricsOverride',{width:760,height:520,deviceScaleFactor:1,mobile:false});
      await js(()=>audit.emit('floating-state-updated',{...audit.floating,view:'week-board',visible:true,dockCollapsed:false}));
      await wait('document.querySelector(".dw-fl-wb-add-btn")');
      const boardDate = await evaluate('document.querySelector(".dw-fl-wb-col").dataset.colDate');
      await click('.dw-fl-wb-add-btn');
      await wait('document.activeElement.matches(".dw-fl-wb-inline-input")');
      await type('跟进 #本周/周看板标签 客户');
      await press('Enter');
      await wait('document.activeElement.matches(".dw-qc-tag-btn.is-primary")');
      assert.equal(await evaluate('document.querySelector(".dw-fl-wb-tag-confirm .dw-qc-tag-btn.is-primary")?.textContent?.trim()'), '新建并创建任务');
      await press('Enter');
      await wait(`audit.calls.filter(x=>x.cmd==="create_tag_pair").length === 2 && audit.calls.filter(x=>x.cmd==="create_task").length === ${flTaskBefore + 5} && !document.querySelector(".dw-fl-wb-inline-input")`);
      assert.equal(await evaluate('audit.snap.tags.find(t=>t.name==="周看板标签").parentId'), await evaluate('audit.snap.tags.find(t=>t.name==="本周").id'));
      const boardTask = await evaluate('audit.snap.tasks.at(-1)');
      assert.equal(boardTask.title, '跟进 客户');
      assert.equal(boardTask.date, boardDate);
      assert.equal(boardTask.tagId, await evaluate('audit.snap.tags.find(t=>t.name==="周看板标签").id'));
      log('QUICK_NEW_TAG_CONFIRM_FLOATING',{capsuleTall:true,capsuleEscape:true,capsuleEnterConfirm:true,capsuleDirectPairSubmit:true,todayDarkFit:true,todayDarkSubmitFit:true,arrowFooterSelect:true,weekBoardDirectSubmit:true});

      // The timer lives in its own webview. Sidebar entry points must leave the clock alone.
      for (const theme of ['light','dark']) {
        for (const [view,width,height] of [['today',364,480],['week-compact',364,520],['week-board',760,520],['month-compact',364,540],['month-board',668,496],['capsule',364,46]]) {
          await rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
          await js((theme,view) => audit.emit('floating-state-updated',{...audit.floating,visible:true,dockCollapsed:false,theme,view}),theme,view);
          await wait(`document.documentElement.dataset.theme==='${theme}' && document.querySelector('.dw-fl-root[data-view="${view}"]')`);
          if (view==='capsule') {
            await wait('document.querySelector(".dw-fl-cap-acts")');
            assert.ok(await js(() => {
              const t = document.querySelector('.dw-fl-cap-time').getBoundingClientRect();
              const title = document.querySelector('.dw-fl-cap-title-btn').getBoundingClientRect();
              const actions = document.querySelector('.dw-fl-cap-acts').getBoundingClientRect();
              return t.right <= title.left && title.width>=165 && title.right<=actions.left && actions.right<=innerWidth
                && document.querySelectorAll('.dw-fl-cap-acts button').length===3;
            }), `${theme} capsule: title or actions misaligned`);
            continue;
          }
          const entry = '.dw-fl-tools .dw-fl-pomo-btn';
          await wait(`document.querySelector('${entry}')`);
          const toggled = await writes('toggle_pomodoro_window');
          await click(entry);
          assert.equal(await writes('toggle_pomodoro_window'),toggled+1);
          if (view !== 'month-board' && view !== 'week-board') assert.ok(await count('.dw-fl-row-hover .dw-pomo-entry'));
          if (view === 'week-compact') assert.equal(await count('.dw-fl-week-cell'), 7);
          if (view === 'week-board') assert.equal(await count('.dw-fl-wb-col'), 7);
          if (['week-compact', 'week-board', 'month-compact', 'month-board'].includes(view)) {
            assert.ok(await js(() => {
              const btn = document.querySelector('.dw-fl-nav-pill.is-icon');
              if (!btn) return false;
              const rect = btn.getBoundingClientRect();
              return btn.textContent.trim() === ''
                && Boolean(btn.getAttribute('aria-label'))
                && Boolean(btn.querySelector('svg'))
                && Math.abs(rect.width - rect.height) <= 1;
            }), `${theme} ${view}: expand/collapse toggle must be icon-only`);
          }
          const hasNotes = !['week-board', 'month-board'].includes(view);
          assert.ok(await js((hasNotes) => {
            const header = document.querySelector('.dw-fl-head');
            const headRect = header.getBoundingClientRect();
            const swRect = header.querySelector('.dw-fl-view-switch').getBoundingClientRect();
            const centered = Math.abs((swRect.left + swRect.width / 2) - (headRect.left + headRect.width / 2)) <= 1.5;
            const controls = [...header.querySelectorAll('button')];
            const title = header.querySelector('.dw-fl-title');
            return centered && controls.length === (hasNotes ? 8 : 7)
              && Boolean(header.querySelector('.dw-fl-notes-trigger')) === hasNotes
              && controls.at(-2).ariaLabel === '浮窗设置' && controls.at(-1).ariaLabel === '收起为精简悬浮条'
              && title.scrollWidth <= title.clientWidth && controls.every((el,i)=>{
              const rect = el.getBoundingClientRect();
              return rect.right<=innerWidth && el.scrollWidth<=el.clientWidth && (!i || controls[i-1].getBoundingClientRect().right<rect.left);
            });
          }, hasNotes), `${theme} ${view}: overlapping, off-center, or truncated header`);
        }
      }
      await rpc('Emulation.setDeviceMetricsOverride',{width:368,height:312,deviceScaleFactor:1,mobile:false});
      await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/?window=pomodoro`});
      await wait('document.querySelector(".dw-pw-clock-num") && [...audit.events.values()].includes("pomodoro:phase-completed")');
      const updateClock = patch => js(patch => {
        audit.pomodoro = {...audit.pomodoro,revision:audit.pomodoro.revision+1,...patch};
        audit.emit('pomodoro:state-updated',audit.pomodoro);
      },patch);
      const finish = (completedPhase, nextPhaseId, nextPhase, minutes) => js(event => {
        audit.emit('pomodoro:phase-completed',{...event,boundTaskId:audit.pomodoro.boundTaskId});
      },{completedPhase,nextPhaseId,nextPhase,minutes});
      const setMini = async on => {
        await click(on ? '[aria-label="收起为迷你胶囊"]' : '.dw-pw-mini-exp');
        await rpc('Emulation.setDeviceMetricsOverride',{width:on?260:368,height:on?86:312,deviceScaleFactor:1,mobile:false});
        await wait(on ? 'document.querySelector(".dw-pw-mini")' : 'document.querySelector(".dw-pw-win")');
        await js(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      };
      const time = text => wait(`document.querySelector("[role=timer]")?.innerText==="${text}"`);
      const initial = await evaluate('audit.pomodoro');
      await updateClock({phaseId:1,status:'running',remainingSeconds:1104,boundTaskId:'audit-task',boundTitle:'Audit initial'});
      await js(old=>audit.emit('pomodoro:state-updated',old),initial);
      await time('18:24');
      await wait('document.querySelector(".dw-pw-phase-tab.is-active")');
      await click('.dw-pw-phase-tab.is-active');
      assert.equal(await count('[role=alertdialog]'),0);
      await click('[aria-label="节奏设置"]');
      await wait('document.querySelector(".dw-pw-settings-head")');
      await press('Escape');
      await wait('document.querySelector(".dw-pw-clock-num")');
      await click('.dw-pw-task-slot button');
      await wait('document.querySelector(".dw-pw-sheet")');
      await press('Escape');
      await time('18:24');
      const checkFlash = async (duration, repeats) => {
        const flash = await js(() => {
          const el = document.querySelector('.dw-pw-frame > .is-ending, .dw-pw-frame > .is-phase-change');
          const pseudo = el.matches('.is-ending') ? '::after' : '::before';
          const style = getComputedStyle(el,pseudo);
          const animation = el.getAnimations({subtree:true}).find(a => a.animationName==='dwPwPhaseFlash');
          if (!animation) return style.animationName;
          const timing = animation.effect.getTiming();
          animation.currentTime = timing.duration * 0.35;
          const peak = Number(style.opacity);
          animation.currentTime = timing.duration * 0.9;
          return [timing.duration, String(timing.iterations), peak, Number(style.opacity), style.pointerEvents];
        });
        assert.deepEqual(flash,duration ? [duration,String(repeats),1,0,'none'] : 'none');
      };
      let id=1;
      for (const [theme,phase,totalSeconds,todayCompletedCount] of [['light','short',300,0],['dark','long',900,3]]) {
        const settings = {...initial.settings,theme};
        await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        await updateClock({settings,phase:'focus',phaseId:++id,status:'running',ready:false,remainingSeconds:6,totalSeconds:1500,todayCompletedCount});
        await time('00:06');
        assert.equal(await count('.dw-pw-root .is-ending'),0);
        await updateClock({remainingSeconds:5});
        await time('00:05');
        assert.equal(await count('.dw-pw-ending-steps .is-left'),5);
        assert.ok(await evaluate(`document.querySelector('.dw-pw-ending-pill').innerText.includes('${phase==='short'?'自动短休':'自动长休'}')`));
        await checkFlash(1250,Infinity);
        assert.equal(await evaluate('document.querySelector(".dw-pw-clock-num").getAnimations().length'),0);
        await updateClock({remainingSeconds:3});
        await time('00:03');
        assert.equal(await count('.dw-pw-ending-steps .is-left'),3);
        await click('.dw-pw-main-cta');
        await wait('!document.querySelector(".dw-pw-ending-pill") && audit.pomodoro.status==="paused"');
        await click('.dw-pw-main-cta');
        await wait('document.querySelector(".dw-pw-ending-pill")');
        await setMini(true);
        await time('00:03');
        await checkFlash(1250,Infinity);
        assert.equal(await count('.dw-pw-root canvas,.dw-pw-flash-overlay'),0);
        assert.ok(await js(() => {
          const hint = document.querySelector('.dw-pw-mini-task');
          const timer = document.querySelector('.dw-pw-mini-time-row');
          const controls = document.querySelector('.dw-pw-mini-ctrl');
          const timeEl = document.querySelector('.dw-pw-mini-time');
          const phaseEl = document.querySelector('.dw-pw-mini-phase');
          const tr = timeEl.getBoundingClientRect();
          const pr = phaseEl.getBoundingClientRect();
          const aligned = Math.abs((tr.top + tr.height / 2) - (pr.top + pr.height / 2)) <= 2;
          return aligned && hint.scrollWidth <= hint.clientWidth && timer.getBoundingClientRect().right <= controls.getBoundingClientRect().left;
        }), 'the final countdown must fit and optically align inside the narrow capsule');
        await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        await checkFlash();
        await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        const toggles = await writes('pomodoro_toggle');
        await updateClock({phase,phaseId:++id,remainingSeconds:totalSeconds,totalSeconds});
        await finish('focus',id,phase,25);
        await wait('document.querySelector(".dw-pw-mini-task").innerText==="专注已完成"');
        await time(phase==='short'?'05:00':'15:00');
        assert.equal(await count('.dw-pw-mini-complete-badge,.is-ending'),0);
        await checkFlash(1000,2);
        await setMini(false);
        await wait('document.querySelector(".dw-pw-break-started") && document.querySelector(".dw-pw-main-cta.is-running")');
        assert.equal(await count('.dw-pw-inflow-card,[role=alertdialog]'),0);
        assert.equal(await writes('pomodoro_toggle'),toggles);
        await checkFlash(1000,2);
        await updateClock({remainingSeconds:totalSeconds-5});
        await wait('!document.querySelector(".dw-pw-break-started")');
        await updateClock({remainingSeconds:6});
        await time('00:06');
        assert.equal(await count('.dw-pw-root .is-ending'),0);
        await updateClock({remainingSeconds:5});
        await time('00:05');
        await checkFlash(1250,Infinity);
        await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        await checkFlash();
        assert.equal(await count('.dw-pw-ending-steps .is-left'),5);
        await click('.dw-pw-chip');
        await wait('!document.querySelector(".is-ending") && audit.pomodoro.remainingSeconds===305');
        await updateClock({remainingSeconds:1});
        await time('00:01');
        await finish(phase,++id,'focus',totalSeconds/60+5);
        await updateClock({phase:'focus',phaseId:id,status:'idle',ready:true,remainingSeconds:1500,totalSeconds:1500});
        await wait('document.querySelector(".dw-pw-inflow-title")?.innerText==="休息结束"');
        await checkFlash();
        assert.equal(await evaluate('audit.pomodoro.status'),'idle');
        await click('.dw-pw-inflow-btn.is-primary');
        await wait('audit.pomodoro.status==="running" && !document.querySelector(".dw-pw-inflow-card")');
      }
      await js(() => audit.fail.add('update_task'));
      const taskCheck = '.dw-pw-task-slot input[type=checkbox]';
      await click(taskCheck);
      await wait('document.querySelector(".dw-pw-toast.is-error")');
      assert.equal(await evaluate(`document.querySelector('${taskCheck}').checked`),false);
      await js(() => audit.fail.delete('update_task'));
      await click(taskCheck);
      await wait(`document.querySelector('${taskCheck}').checked`);
      for (const skip of [true,false]) {
        await updateClock({settings:{...initial.settings,autoStartBreak:false,afterFocus:'manual'},phase:'short',phaseId:++id,status:'idle',ready:true,remainingSeconds:300,totalSeconds:300});
        await finish('focus',id,'short',25);
        await wait('document.querySelector(".dw-pw-inflow-btn")?.innerText==="跳过休息"');
        if (skip) {
          await js(() => document.querySelector('.dw-pw-inflow-btn').focus());
          for (const type of ['keyDown','keyUp']) await rpc('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32});
        } else {
          await byText('.dw-pw-inflow-btn','开始休息');
        }
        await wait('!document.querySelector(".dw-pw-inflow-card")');
        assert.deepEqual(await evaluate('[audit.pomodoro.phase,audit.pomodoro.status]'),skip?['focus','idle']:['short','running']);
      }
      // Verify approved 5s -> 3s Grace -> Flow count-up -> Finish Flow into Short Break
      await updateClock({
        settings:{...initial.settings,autoStartBreak:false,afterFocus:'flow'},
        phase:'focus',phaseId:++id,status:'grace',ready:false,remainingSeconds:0,totalSeconds:1500,graceRemainingSeconds:3,flowSeconds:0,todayCompletedCount:1,todayFocusMinutes:25,
      });
      await time('00:00');
      await wait('document.querySelector(".dw-pw-inflow-btn") && document.querySelector(".dw-pw-inflow-card").innerText.includes("直接进心流")');
      await byText('.dw-pw-inflow-btn','直接进心流');
      await wait('audit.pomodoro.status==="flow"');
      await updateClock({status:'flow',flowSeconds:194,graceRemainingSeconds:0});
      await time('+03:14');
      await wait('document.querySelector(".dw-pw-flow-bar")?.innerText.includes("总计 28 分")');
      await click('.dw-pw-inflow-btn.is-primary');
      await wait('audit.pomodoro.status==="running" && audit.pomodoro.phase==="short" && audit.pomodoro.todayFocusMinutes===28');
      const dock = async (edge,collapsed) => {
        await js(([edge,collapsed]) => {
          const pStatus = audit.pomodoro?.status ?? 'idle';
          const dockSlim = Boolean(edge) && Boolean(collapsed) && (pStatus === 'idle' || pStatus === 'paused');
          Object.assign(audit.pomodoroWindow,{visible:true,mini:false,dockedEdge:edge,dockCollapsed:collapsed,dockSlim});
          audit.emit('pomodoro-window-state-updated',structuredClone(audit.pomodoroWindow));
        },[edge,collapsed]);
        await rpc('Emulation.setDeviceMetricsOverride',{width:collapsed?124:356,height:collapsed?84:312,deviceScaleFactor:1,mobile:false});
      };
      await updateClock({phase:'focus',status:'running',ready:false,remainingSeconds:730,totalSeconds:1500,
        settings:{...initial.settings,roundsPerCycle:12},todayCompletedCount:4});
      for(const edge of ['left','right']) {
        await dock(edge,true);
        await wait(`document.querySelector('.dw-pw-root[data-edge="${edge}"] .dw-pw-edge-tab')`);
        await js(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        await time('12:10');
        assert.equal(await count('.dw-pw-dots i'),12);
        assert.equal(await count('.dw-pw-dots .is-done'),4);
        assert.equal(await count('.dw-pw-resize-edge'),0);
        assert.deepEqual(await js(()=>{
          const tab=document.querySelector('.dw-pw-edge-tab'),rect=tab.getBoundingClientRect();
          return [rect.left,rect.right,tab.clientWidth,tab.scrollWidth];
        }),edge==='left'?[0,112,112,112]:[12,124,112,112]);
        const moveTo = (x,y) => rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
        if (edge==='left') {
          await moveTo(50,40);
          await wait('document.querySelector(".dw-pw-win")');
          await dock(edge,false);
          await moveTo(-40,-40);
          await wait('document.querySelector(".dw-pw-edge-tab")');
        }
        await click('.dw-pw-edge-expand');
        await wait('document.querySelector(".dw-pw-win")');
        await dock(edge,false);
        await click('[aria-label="固定展开"]');
        await wait('audit.pomodoro.settings.keepDockedVisible');
        await moveTo(150,100);
        await moveTo(-40,-40);
        await pause(550);
        assert.equal(await count('.dw-pw-win'),1);
        await click('[aria-label="收起到屏幕边缘"]');
        await wait('document.querySelector(".dw-pw-edge-tab") && !audit.pomodoro.settings.keepDockedVisible');
      }
      // Regression: after a break completes naturally (ready=true, status=idle) or after Skip,
      // collapsing the docked window must shrink to the 10px slim edge fin instead of getting stuck on the 118px side tab.
      await dock('right',false);
      await finish('short',++id,'focus',5);
      await updateClock({phase:'focus',phaseId:id,status:'idle',ready:true,remainingSeconds:1500,totalSeconds:1500,todayCompletedCount:3});
      await wait('document.querySelector(".dw-pw-status-strip")?.innerText.includes("休息已结束")');
      await byText('.dw-pw-inflow-btn','稍后');
      await wait('!document.querySelector(".dw-pw-status-strip")');
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x:-40,y:-40});
      await wait('document.querySelector(".dw-pw-dock-fin-btn.is-edge-right") && !document.querySelector(".dw-pw-edge-tab")');
      await click('.dw-pw-dock-fin-btn.is-edge-right');
      await wait('document.querySelector(".dw-pw-win")');
      await dock('right',false);
      await finish('short',++id,'focus',5);
      await updateClock({phase:'focus',phaseId:id,status:'idle',ready:true,remainingSeconds:1500,totalSeconds:1500,todayCompletedCount:3});
      await wait('document.querySelector(".dw-pw-status-strip")?.innerText.includes("休息已结束")');
      await click('[aria-label="收起到屏幕边缘"]');
      await wait('document.querySelector(".dw-pw-dock-fin-btn.is-edge-right") && !document.querySelector(".dw-pw-edge-tab")');
      await click('.dw-pw-dock-fin-btn.is-edge-right');
      await wait('document.querySelector(".dw-pw-win") && !document.querySelector(".dw-pw-status-strip")');
      await dock('right',false);
      await updateClock({phase:'focus',phaseId:++id,status:'idle',ready:true,remainingSeconds:1500,totalSeconds:1500,todayCompletedCount:3});
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x:120,y:120});
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x:-40,y:-40});
      await wait('document.querySelector(".dw-pw-dock-fin-btn.is-edge-right") && !document.querySelector(".dw-pw-edge-tab")');
      log('POMODORO_VIEWS',{bothThemes:true,autoShortAndLong:true,manualStartOrSkip:true,tenSecondWarning:true,backgroundFlash:true,completionFlashes:2,mini:true,staleTickIgnored:true,reducedMotion:true,dockEdges:2,idleSlimFinRegression:true});
    }
    if (mode === 'subtasks') {
      const openDrawer = async () => {
        await wait('document.querySelector(".dw-event-title")');
        await pointerByText('.dw-event-title','Audit initial');
        await wait('document.querySelector(".dw-subtask-list")');
      };
      const order = selector => js(s => [...document.querySelectorAll(s)].map(el => el.textContent), selector);
      const switchWindow = async (query, fresh = false) => {
        if (fresh) await evaluate('sessionStorage.removeItem("test-subtasks")');
        else await evaluate('sessionStorage.setItem("test-subtasks",JSON.stringify(audit.snap.tasks[0].subtasks))');
        await rpc('Page.navigate',{url:`http://127.0.0.1:${port}/${query}`});
      };
      const grip = text => `[aria-label="拖动排序：${text}"]`;
      const mouse = (type, point, buttons) => rpc('Input.dispatchMouseEvent',{type,...point,button:buttons || type==='mouseReleased'?'left':'none',buttons,clickCount:1});
      const dragSubtask = async (from, to, ratio, cancel = false) => {
        const [start, end] = await js((a,b,ratio) => {
          const source = document.querySelector(a);
          const target = document.querySelector(b).closest('.dw-sortable-subtask-row');
          source.scrollIntoView({block:'center'});
          const gripRect = source.getBoundingClientRect(), row = target.getBoundingClientRect();
          const x = gripRect.left + gripRect.width / 2;
          const y = gripRect.top + gripRect.height / 2;
          const hit = document.elementFromPoint(x,y);
          if (!source.contains(hit)) throw Error(`Invalid grip hit: ${x},${y} ${hit?.className?.baseVal ?? hit?.className}`);
          const clip = source.closest('.win-scroll')?.getBoundingClientRect();
          if (clip && (row.top + row.height*ratio < clip.top || row.top + row.height*ratio > clip.bottom)) throw Error(`Drop target outside viewport: ${row.top},${row.bottom}; clip ${clip.top},${clip.bottom}`);
          return [{x,y}, {x,y:row.top + row.height*ratio}];
        },grip(from),grip(to),ratio);
        const before = await writes('update_task');
        await mouse('mouseMoved',start,0);
        await mouse('mousePressed',start,1);
        await wait('document.querySelector(".dw-sortable-subtask-row[data-dragging]")');
        await mouse('mouseMoved',end,1);
        await wait('document.querySelector(".dw-sortable-subtask-row[data-insert]")');
        assert.equal(await js(() => {
          const active = document.querySelector('.dw-sortable-subtask-row[data-dragging][data-moved="true"]');
          if (!active) return false;
          const nonZero = t => Boolean(t && t !== 'none' && t !== 'translateY(0px)');
          const shiftedSibling = [...active.parentElement.children].some(el => el !== active && nonZero(el.style.transform));
          const noTooltip = !document.querySelector('.dw-tooltip');
          return nonZero(active.style.transform) && shiftedSibling && noTooltip;
        }), true, 'dragged subtask bar and displaced siblings must visually move during drag without showing tooltip');
        assert.equal(await writes('update_task'), before, 'dragging must not save before pointerup');
        if (cancel === 'escape') await press('Escape');
        if (cancel === 'return') await mouse('mouseMoved',start,1);
        await mouse('mouseReleased',cancel === 'return' ? start : end,0);
        await wait('!document.querySelector(".dw-sortable-subtask-row[data-dragging], .dw-sortable-subtask-row[data-insert]")');
      };
      const savedOrder = () => evaluate('audit.snap.tasks[0].subtasks.map(s=>s.id).join("")');
      assert.equal(await js(() => {
        const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        document.body.dispatchEvent(ev);
        return ev.defaultPrevented;
      }), true, 'main window must prevent default contextmenu');
      await openDrawer();
      await dragSubtask('A','C',0.8,'escape');
      await dragSubtask('A','C',0.8,'return');
      assert.deepEqual(await order('.dw-subtask-text'), ['A','B','C']);
      // Verify dragging directly from the subtask row bar with horizontal drift + vertical overshoot
      {
        const [bodyStart, bodyEnd] = await js(() => {
          const texts = [...document.querySelectorAll('.dw-subtask-text')];
          const a = texts.find(el => el.textContent === 'A').getBoundingClientRect();
          const c = texts.find(el => el.textContent === 'C').getBoundingClientRect();
          return [{ x: a.left + 8, y: a.top + a.height / 2 }, { x: a.left - 48, y: c.bottom + 24 }];
        });
        await mouse('mouseMoved', bodyStart, 0);
        await mouse('mousePressed', bodyStart, 1);
        await mouse('mouseMoved', bodyEnd, 1);
        await wait('document.querySelector(".dw-sortable-subtask-row[data-dragging][data-moved=true]")');
        await mouse('mouseReleased', bodyEnd, 0);
        await wait('!document.querySelector(".dw-sortable-subtask-row[data-dragging]")');
        assert.deepEqual(await order('.dw-subtask-text'), ['B','C','A']);
        assert.equal(await js(() => document.querySelectorAll('.dw-subtask-item input:checked').length), 1, 'row drag must not toggle checkbox');
      }
      await dragSubtask('A','B',0.2);
      assert.deepEqual(await order('.dw-subtask-text'), ['A','B','C']);
      await dragSubtask('A','C',0.8);
      assert.deepEqual(await order('.dw-subtask-text'), ['B','C','A']);
      assert.equal(await writes('update_task'), 0);
      await byText('.dw-drawer-right button','保存');
      await wait('!document.querySelector(".dw-drawer-right")');
      await switchWindow('?window=floating');
      await wait('document.querySelector(".dw-fl-root[data-theme=dark] .dw-fl-sub-trigger")');
      await rpc('Emulation.setDeviceMetricsOverride',{width:364,height:480,deviceScaleFactor:1,mobile:false});
      await js(() => document.fonts.ready);
      const headerMetrics = await js(() => {
        const title = document.querySelector('.dw-fl-title');
        const titleBtn = document.querySelector('.dw-fl-title-btn');
        const sw = document.querySelector('.dw-fl-view-switch');
        const tools = document.querySelector('.dw-fl-tools');
        const head = document.querySelector('.dw-fl-head');
        return {
          tabs: [...sw.querySelectorAll('[role=tab]')].map(b => b.textContent.trim()),
          truncated: title.scrollWidth > title.clientWidth,
          gapTitleToSwitch: sw.getBoundingClientRect().left - titleBtn.getBoundingClientRect().right,
          gapSwitchToTools: tools.getBoundingClientRect().left - sw.getBoundingClientRect().right,
          toolsInsideHead: tools.getBoundingClientRect().right <= head.getBoundingClientRect().right + 0.5,
          toolOrder: [...tools.querySelectorAll('.dw-fl-ico')].map((b) => b.getAttribute('aria-label')),
          leftLockBadge: Boolean(document.querySelector('.dw-fl-head-meta .dw-fl-lock-badge')),
        };
      });
      assert.deepEqual(headerMetrics.tabs, ['日', '周', '月']);
      assert.equal(headerMetrics.truncated, false, 'floating header date must not be truncated at 364px');
      assert.ok(headerMetrics.gapTitleToSwitch >= 4 && headerMetrics.gapSwitchToTools >= 4, 'floating header columns must not overlap');
      assert.equal(headerMetrics.toolsInsideHead, true, 'floating header tools must stay inside 364px header');
      assert.deepEqual(headerMetrics.toolOrder, ['展开便签侧栏','打开番茄浮窗','浮窗设置','收起为精简悬浮条']);
      assert.equal(headerMetrics.leftLockBadge, false);
      await click('.dw-fl-tools [aria-label="打开番茄浮窗"]');
      assert.equal(await writes('toggle_pomodoro_window'),1);
      await click('.dw-fl-tools [aria-label="浮窗设置"]');
      await wait('document.querySelector(".dw-fl-popover")');
      assert.equal(await count('.dw-fl-popover [role=switch]'),2);
      assert.doesNotMatch(await evaluate('document.querySelector(".dw-fl-popover").innerText'),/Ctrl\+M|隐藏|贴边计时|移开鼠标自动退回轻透|边缘吸附收起|移开自动收起|固定当前位置/);
      const lockToggle = '.dw-fl-popover [aria-label="锁定位置"]';
      await click(lockToggle);
      await wait('document.querySelector(".dw-fl-root").dataset.locked==="true"');
      assert.equal(await js(() => {
        const t = document.querySelector('.dw-fl-title');
        return t.scrollWidth > t.clientWidth;
      }), false, 'floating header date must remain untruncated when locked');
      await click(lockToggle);
      await wait('document.querySelector(".dw-fl-root").dataset.locked==="false"');
      const openMain = 'open_main_window_focus';
      await press('m',2);
      assert.equal(await writes(openMain),0,'Ctrl+M must not open the main window from the floating window');
      assert.equal(await count('.dw-fl-title-btn[data-dw-tip-kbd]'),0);
      await click('.dw-fl-pop-close');
      await wait('!document.querySelector(".dw-fl-popover")');
      const pointerAction = async (selector, dx = 0, dy = 0) => {
        const pt = await js(s => {
          const el = document.querySelector(s);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        }, selector);
        assert.ok(pt, `Expected element for pointer action: ${selector}`);
        await rpc('Input.dispatchMouseEvent', {type:'mouseMoved', x:pt.x, y:pt.y});
        await rpc('Input.dispatchMouseEvent', {type:'mousePressed', x:pt.x, y:pt.y, button:'left', buttons:1, clickCount:1});
        if (dx || dy) {
          await rpc('Input.dispatchMouseEvent', {type:'mouseMoved', x:pt.x + dx, y:pt.y + dy, button:'left', buttons:1});
        }
        await rpc('Input.dispatchMouseEvent', {type:'mouseReleased', x:pt.x + dx, y:pt.y + dy, button:'left', buttons:0, clickCount:1});
      };
      await pointerAction('.dw-fl-title-btn');
      await wait(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).length===1`);
      assert.equal(await writes('begin_floating_drag'),0,'clicking floating header title must not start drag');
      assert.deepEqual(
        await evaluate(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).at(-1).args`),
        {date:'2026-10-01', taskId:null, calendarView:'day', module:null, noteId:null},
      );
      await pointerAction('.dw-fl-title-btn', 2, 1);
      await wait(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).length===2`);
      assert.equal(await writes('begin_floating_drag'),0,'small pointer jitter on title must remain a click');
      await pointerAction('.dw-fl-title-btn', 16, 0);
      await wait('audit.calls.filter(c=>c.cmd==="end_floating_drag").length===1');
      assert.equal(await writes('begin_floating_drag'),1,'dragging from passthrough title must still drag window');
      assert.equal(await writes(openMain),2,'dragging from passthrough title must not open main window');
      await pointerAction('.dw-fl-title-btn');
      await wait(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).length===3`);
      await click('.dw-fl-view-switch [role=tab]:nth-child(3)');
      await wait('document.querySelector(".dw-fl-root").dataset.view==="month-compact"');
      await click('.dw-fl-nav-seg[aria-label="下个月"]');
      await pointerAction('.dw-fl-title-btn');
      await wait(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).length===4`);
      const monthFocusArgs = await evaluate(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).at(-1).args`);
      assert.equal(monthFocusArgs.calendarView, 'month');
      assert.match(monthFocusArgs.date, /^2026-11-/);
      await click('.dw-fl-tools [aria-label="收起为精简悬浮条"]');
      await wait('document.querySelector(".dw-fl-cap-title-btn")');
      await pointerAction('.dw-fl-cap-title-btn');
      await wait(`audit.calls.filter(c=>c.cmd===${JSON.stringify(openMain)}).length===5`);
      await click('.dw-fl-cap-acts [aria-label^="展开"]');
      await wait('document.querySelector(".dw-fl-view-switch")');
      await click('.dw-fl-view-switch [role=tab]:nth-child(1)');
      await wait('document.querySelector(".dw-fl-root").dataset.view==="today"');
      await js(() => document.querySelector('.dw-fl-head').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
      assert.doesNotMatch(await evaluate('document.querySelector(".dw-fl-ctx-menu").innerText'),/Ctrl\+M|隐藏/);
      await press('Escape');
      await wait('!document.querySelector(".dw-fl-ctx-menu")');
      await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
      assert.equal(await js(() => {
        const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        document.body.dispatchEvent(ev);
        return ev.defaultPrevented;
      }), true, 'floating window must prevent default contextmenu');
      await click('.dw-fl-sub-trigger');
      assert.deepEqual(await order('.dw-fl-sub-item label .dw-fl-sub-text'), ['B','C','A']);
      const checked = '.dw-fl-sub-item input:checked';
      const checkImage = () => js(s => getComputedStyle(document.querySelector(s)).backgroundImage, checked);
      assert.match(await checkImage(), /svg\+xml/);
      const point = await js(s => {const r = document.querySelector(s).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};}, checked);
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await wait('document.querySelector(".dw-fl-sub-item input:checked:hover")');
      assert.match(await checkImage(), /svg\+xml/);
      await fault('update_task',true);
      await dragSubtask('A','B',0.2);
      await wait('document.querySelector(".dw-fl-toast.is-error")');
      assert.deepEqual(await order('.dw-fl-sub-item label .dw-fl-sub-text'), ['B','C','A']);
      await fault('update_task',false);
      await dragSubtask('A','B',0.2);
      await wait('audit.snap.tasks[0].subtasks[0].id === "A"');
      assert.deepEqual(await evaluate('audit.snap.tasks[0].subtasks.map(s => [s.id,s.done])'), [['A',false],['B',true],['C',false]]);
      await switchWindow('');
      await openDrawer();
      assert.deepEqual(await order('.dw-subtask-text'), ['A','B','C']);
      await byText('.dw-drawer-right button','关闭');
      await click('.dw-sub-popover-trigger');
      await wait('document.querySelector(".dw-sub-popover")?.style.visibility === "visible"');
      await dragSubtask('A','B',0.8,'escape');
      assert.equal(await writes('set_subtask_schedule'), 0, 'reordering must not schedule');
      assert.equal(await count('.dw-sub-popover'), 1);
      assert.equal(await writes('update_task'), 0);
      await defer('update_task');
      await dragSubtask('A','B',0.8);
      await wait('audit.pending.some(p=>p.cmd==="update_task")');
      assert.deepEqual(await order('.dw-sub-pop-text'), ['A','B','C']);
      await js(s => document.querySelector(s).focus(), grip('A'));
      await press('ArrowDown');
      assert.equal(await writes('update_task'), 1);
      await release('update_task');
      await wait('!document.querySelector(".dw-sub-pop-list .dw-subtask-grip[aria-disabled]")');
      assert.equal(await savedOrder(), 'BAC');
      assert.deepEqual(await order('.dw-sub-pop-text'), ['B','A','C']);
      assert.equal(await evaluate('audit.snap.tasks[0].startMin'),607);
      log('SUBTASK_ORDER',{drawerDrag:true,floatingDrag:true,timelinePopoverDrag:true,cancel:true,reopen:true,failedWritePreserved:true});
      await switchWindow('?all-day');
      const toggleAllDaySubtask = async (done, keyboard = false, day = false) => {
        const trigger = day ? '.dw-day-allday-bar .dw-allday-sub-btn' : '.dw-all-task-subtasks > button';
        const box = (day ? '.dw-allday-sub-popover' : '.dw-all-task-subtasks') + ' input[type=checkbox]';
        await wait(`document.querySelector('${trigger}')`);
        assert.equal(await js((s) => {
          const btn = document.querySelector(s);
          const text = btn.textContent.trim();
          return btn.querySelectorAll('svg').length >= 1 && !text.includes('查看子任务') && !text.includes('收起子任务');
        }, trigger), true, 'all-day subtask toggle should show icon without verbose text');
        const before = await writes('update_task');
        const doneBefore = await writes('set_subtask_done');
        await click(trigger);
        await wait(`document.querySelector('${box}')?.getBoundingClientRect().width > 0`);
        assert.equal(await writes('update_task'), before);
        assert.equal(await js(() => {
          const list = document.querySelector('.dw-all-task-subtasks-list');
          const card = list.closest('.dw-allday-sub-popover, [role=button]').getBoundingClientRect();
          return list.scrollWidth <= list.clientWidth + 1 && list.getBoundingClientRect().right <= card.right;
        }), true, 'expanded subtask names must fit the card');
        if (keyboard) {
          await js(s => document.querySelector(s).focus(), box);
          for (const type of ['keyDown','keyUp']) await rpc('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32});
        } else await click(box);
        await wait(`audit.snap.tasks[0].subtasks[0].done === ${done}`);
        assert.equal(await writes('set_subtask_done'),doneBefore+1);
        assert.deepEqual(await evaluate('audit.calls.findLast(x=>x.cmd==="set_subtask_done").args'),{taskId:'audit-task',subtaskId:'B',done});
        assert.equal(await evaluate('audit.snap.tasks[0].subtasks[0].completedAt'),done ? '2026-10-01T01:00:00.000Z' : null);
        const beforeReorder = await savedOrder();
        assert.equal(beforeReorder, 'BAC');
        await dragSubtask('A','B',0.2);
        assert.equal(await savedOrder(), 'ABC');
        assert.equal(await writes('update_task'), before + 1);
        await js(s => document.querySelector(s).focus(), grip('A'));
        await press('ArrowDown');
        await wait('!document.querySelector(".dw-all-task-subtasks-list .dw-subtask-grip[aria-disabled]")');
        assert.equal(await savedOrder(), beforeReorder);
        assert.equal(await writes('update_task'), before + 2);
        assert.equal(await writes('set_subtask_schedule'), 0);
        assert.equal(await writes('set_subtask_done'),doneBefore+1);
        assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), '拖动排序：A');
        assert.equal(await evaluate('audit.snap.tasks[0].done'), false);
        assert.equal(await count('.dw-drawer-right'), 0);
      };
      await toggleAllDaySubtask(false, false, true);
      await press('Escape');
      await wait('!document.querySelector(".dw-allday-sub-popover")');
      await byText('.dw-view-switch button','月');
      await toggleAllDaySubtask(true);
      await click('[aria-label="全部任务管理"]');
      await toggleAllDaySubtask(false, true);
      log('ALL_DAY_SUBTASKS',{day:true,month:true,allTasks:true,keyboard:true,parentUnchanged:true});
      await switchWindow('?long-subtasks');
      await wait('document.querySelector(".dw-sub-more-btn")');
      assert.equal(await js(() => {
        const btn = document.querySelector('.dw-sub-more-btn');
        return Boolean(btn && btn.querySelector('svg') && btn.textContent.trim() === '');
      }), true, 'timeline subtask expand button must be icon-only');
      await click('.dw-sub-more-btn');
      await wait('document.querySelector(".dw-sub-popover")?.style.visibility === "visible"');
      const [start, edge] = await js(s => {
        const grip = document.querySelector(s).getBoundingClientRect();
        const box = document.querySelector('.dw-sub-pop-list').getBoundingClientRect();
        const x = grip.left + grip.width / 2;
        return [{x,y:grip.top + grip.height / 2},{x,y:box.bottom - 4}];
      },grip('B'));
      await mouse('mouseMoved',start,0);
      await mouse('mousePressed',start,1);
      await mouse('mouseMoved',edge,1);
      await wait('document.querySelector(".dw-sub-pop-list [data-insert=after]")');
      assert.ok(await evaluate('document.querySelector(".dw-sub-pop-list").scrollTop') > 0);
      assert.equal(await writes('update_task'),0);
      await mouse('mouseReleased',edge,0);
      await wait('audit.snap.tasks[0].subtasks.at(-1).id === "B"');
      assert.equal(await writes('update_task'),1);
      log('SUBTASK_SCROLL',{autoScroll:true,moveToLast:true});

      // Isolate the cascade fixture from earlier drag-order persistence checks.
      await switchWindow('?flex-locate', true);
      await wait('document.querySelector(".dw-day-allday-more-row button")');
      await click('.dw-day-allday-more-row button');
      const flexToggle = '.dw-day-allday-bar .dw-allday-sub-btn';
      await wait(`document.querySelector('${flexToggle}')`);
      await click(flexToggle);
      await wait('document.querySelector(".dw-allday-sub-popover .dw-all-task-subtasks-list")');
      assert.equal(await count('.dw-drawer-right'), 0);
      assert.equal(await writes('update_task'), 0);
      await press('Escape');
      await wait('!document.querySelector(".dw-allday-sub-popover")');
      log('FLEX_EXPAND_LOCATION',{topAllDayPopover:true,writes:0});

      const openFlexDrawer = async () => {
        await pointerByText('.dw-allday-chip-title','Audit initial');
        await wait('document.querySelector(".dw-subtask-list")');
      };
      await openFlexDrawer();
      const longText = 'VeryLongSubtaskName'.repeat(12);
      for (const theme of ['light', 'dark']) {
        await mouse('mouseMoved',{x:0,y:0},0);
        const titlePoint = await js(async (theme, text) => {
          document.documentElement.dataset.theme = theme;
          const title = [...document.querySelectorAll('.dw-subtask-text')].find(el => el.textContent === text);
          title.scrollIntoView({block:'center', behavior:'instant'});
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          if (title.scrollWidth <= title.clientWidth) throw Error('Long subtask must be truncated in its row');
          const r = title.getBoundingClientRect();
          const x = Math.floor(r.left + r.width/2), y = Math.floor(r.top + r.height/2);
          if (document.elementFromPoint(x, y) !== title) throw Error(`Subtask title not hit at ${x},${y}`);
          return {x,y};
        }, theme, longText);
        await mouse('mouseMoved',titlePoint,0);
        await wait(`document.querySelector('.dw-tooltip.is-visible .dw-tooltip-text')?.textContent === ${JSON.stringify(longText)}`);
        await wait(`(() => {
          const tip = document.querySelector('.dw-tooltip.is-visible');
          const r = tip?.getBoundingClientRect();
          return r?.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
            && tip.scrollWidth <= tip.clientWidth;
        })()`);
      }
      const edit = text => click(`[aria-label="编辑子任务：${text}"]`);
      const replace = async value => {
        await wait('document.activeElement?.matches(".dw-subtask-edit-input")');
        await evaluate('document.activeElement.select()');
        await type(value);
      };
      const beforeEdit = await evaluate('audit.snap.tasks.find(t=>t.id==="audit-task").subtasks');
      const originalTitles = beforeEdit.map(s => s.text);
      await edit('B');
      await replace('取消这次改名');
      await press('Escape');
      assert.deepEqual(await order('.dw-subtask-text'), originalTitles);
      assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), '编辑子任务：B');
      await edit('B');
      await replace('   ');
      await press('Enter');
      assert.deepEqual(await order('.dw-subtask-text'), originalTitles, 'blank edits must keep the original title');
      await edit('B');
      await replace('  已改名的子任务  ');
      await press('Enter');
      assert.ok((await order('.dw-subtask-text')).includes('已改名的子任务'));
      assert.equal(await writes('update_task'), 0);
      await edit('已改名的子任务');
      await replace('  最终标题  ');
      await press('s',2);
      await wait('!document.querySelector(".dw-drawer-right")');
      const savedSubtasks = beforeEdit.map(s => s.id === 'B' ? {...s, text:'最终标题'} : s);
      assert.deepEqual(await evaluate('audit.snap.tasks.find(t=>t.id==="audit-task").subtasks'), savedSubtasks);
      assert.equal(await writes('update_task'), 1);
      assert.deepEqual(await evaluate('audit.calls.findLast(x=>x.cmd==="update_task").args.input.changedSubtaskDoneIds'),[],'a rename is not a completion edit');
      await openFlexDrawer();
      assert.deepEqual(await order('.dw-subtask-text'), savedSubtasks.map(s => s.text));
      log('DRAWER_SUBTASK_EDIT',{tooltipLightAndDark:true,escape:true,blankPreserved:true,shortcutSave:true,reopen:true});

      // Verify parent completion cascades to undone subtasks and restores pre-completion state in Drawer & card checkbox
      const drawerSubStates = () => js(() => [...document.querySelectorAll('.dw-drawer-right .dw-subtask-item input[type="checkbox"]')].map(i => i.checked));
      const initialDrawerSubs = await drawerSubStates();
      assert.deepEqual(initialDrawerSubs, [false, true, false], 'pre-completion subtasks should be [false, true, false]');
      await click('.dw-drawer-right .dw-insp-title-row input[type="checkbox"]');
      assert.deepEqual(await drawerSubStates(), [true, true, true], 'checking parent in drawer must immediately check undone subtasks');
      await click('.dw-drawer-right .dw-insp-title-row input[type="checkbox"]');
      assert.deepEqual(await drawerSubStates(), [false, true, false], 'unchecking parent in drawer before save must restore pre-completion subtasks');
      assert.equal(await js(() => Boolean(document.querySelector('.dw-insp-dirty-badge'))), false, 'reverting parent checkbox in drawer must clear dirty badge');
      // Check parent in drawer and save, then reopen and uncheck parent and save
      await click('.dw-drawer-right .dw-insp-title-row input[type="checkbox"]');
      await press('s', 2);
      await wait('!document.querySelector(".dw-drawer-right")');
      const afterDrawerComplete = await evaluate('audit.snap.tasks.find(t=>t.id==="audit-task")');
      assert.equal(afterDrawerComplete.done, true);
      assert.deepEqual(afterDrawerComplete.subtasks.map(s => [s.id, s.done, Boolean(s.autoCompletedByParent)]), [['A', true, true], ['B', true, false], ['C', true, true]]);
      // Quick-uncheck directly on the top all-day chip checkbox -> restores A & C to false while keeping B true
      await js(() => [...document.querySelectorAll('.dw-allday-chip')].find(el => el.querySelector('.dw-allday-sub-btn')).querySelector('input.dw-checkbox').click());
      await wait('audit.snap.tasks.find(t=>t.id==="audit-task").done === false');
      const afterCardUncheck = await evaluate('audit.snap.tasks.find(t=>t.id==="audit-task")');
      assert.deepEqual(afterCardUncheck.subtasks.map(s => [s.id, s.done, Boolean(s.autoCompletedByParent)]), [['A', false, false], ['B', true, false], ['C', false, false]]);
      log('PARENT_SUBTASK_CASCADE',{drawerPreviewAndRevert:true,drawerSaveCascade:true,cardUncheckRestore:true});

      await rpc('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
      await switchWindow('?schedule=light');
      await wait('location.search === "?schedule=light" && audit.calls.some(x => x.cmd === "list_recurring_occurrences_range") && document.querySelector(".dw-progress-box") && !document.querySelector(".dw-occurrence-status")');
      await js(() => new Promise(r => setTimeout(r, 250)));
      const dayHeaderBefore = await js(() => {
        const heading = document.querySelector('.dw-canvas-heading').getBoundingClientRect();
        const progress = document.querySelector('.dw-progress-box').getBoundingClientRect();
        const prevBtn = document.querySelector('.dw-step-group button[aria-label="前一天"]').getBoundingClientRect();
        const nextBtn = document.querySelector('.dw-step-group button[aria-label="后一天"]').getBoundingClientRect();
        const todayBtn = [...document.querySelectorAll('.dw-step-group button')].find(b => b.textContent.trim() === '回到今天');
        return {
          inLeftGroup: Boolean(document.querySelector('.dw-canvas-header-left .dw-progress-box')),
          progressAfterHeading: progress.left >= heading.right - 1 && Math.abs((progress.top + progress.height / 2) - (heading.top + heading.height / 2)) < 4,
          progressBeforeNav: progress.right <= prevBtn.left + 1,
          hasTodayBtn: Boolean(todayBtn),
          progressVal: document.querySelector('.dw-progress-val')?.textContent?.trim(),
          hasEmpty: Boolean(document.querySelector('.dw-timeline-empty')),
          progressLeft: progress.left,
          progressTop: progress.top,
          progressGap: progress.left - heading.right,
          prevRight: prevBtn.right,
          prevTop: prevBtn.top,
          nextRight: nextBtn.right,
          nextTop: nextBtn.top,
        };
      });
      assert.equal(dayHeaderBefore.inLeftGroup, true);
      assert.equal(dayHeaderBefore.progressAfterHeading, true);
      assert.equal(dayHeaderBefore.progressBeforeNav, true);
      assert.equal(dayHeaderBefore.hasTodayBtn, false, 'today button must be hidden on today in day view');
      assert.equal(dayHeaderBefore.progressVal, '0/1', 'all-day parent counts even with an empty timeline');
      assert.equal(await evaluate('document.querySelector(".dw-timeline-empty-card").textContent.trim()'), '暂无定时安排，双击空白处添加');
      assert.equal(dayHeaderBefore.hasEmpty, true);

      await click('.dw-day-allday-bar .dw-allday-sub-btn');
      await wait('document.querySelector(".dw-allday-sub-popover .dw-subtask-arrange")');
      assert.equal(await js(() => document.querySelector('.dw-subtask-arrange')?.hasAttribute('draggable')), false,
        'subtask arrange trigger must use pointer drag instead of native HTML5 draggable');
      const subtaskPointAt = async (minute) => js((min) => {
        const scroll = document.querySelector('.dw-timeline-scroll');
        const grid = document.querySelector('.dw-timeline-grid');
        scroll.scrollTop = Math.max(0, min - scroll.clientHeight / 2);
        const r = grid.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + min) };
      }, minute);
      const arrangeBtnCenter = async () => js(() => {
        const r = document.querySelector('.dw-subtask-arrange').getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      });
      const arrangeSrc = await arrangeBtnCenter();
      const dropTarget = await subtaskPointAt(753);
      // 1) Drag to timeline, verify live cursor + grid ghost, drag back onto button and release -> cancel with 0 writes (no click trigger)
      await mouse('mouseMoved', arrangeSrc, 0);
      await mouse('mousePressed', arrangeSrc, 1);
      await mouse('mouseMoved', { x: arrangeSrc.x + 16, y: arrangeSrc.y }, 1);
      await mouse('mouseMoved', dropTarget, 1);
      await wait('document.querySelector(".dw-pool-drag-ghost")?.textContent.includes("整理销售数据")');
      await wait('document.querySelector(".dw-grid-ghost")?.style.top === "750px" && document.querySelector(".dw-grid-ghost")?.style.height === "30px" && document.querySelector(".dw-grid-ghost")?.textContent.includes("安排：整理销售数据")');
      await mouse('mouseMoved', arrangeSrc, 1);
      await wait('!document.querySelector(".dw-grid-ghost")');
      await mouse('mouseReleased', arrangeSrc, 0);
      await wait('!document.querySelector(".dw-pool-drag-ghost")');
      assert.equal(await writes('set_subtask_schedule'), 0, 'canceling drag back onto arrange button must not trigger click scheduling');
      // 2) Drag to timeline and press Escape -> cancel with 0 writes
      await mouse('mouseMoved', arrangeSrc, 0);
      await mouse('mousePressed', arrangeSrc, 1);
      await mouse('mouseMoved', dropTarget, 1);
      await wait('document.querySelector(".dw-grid-ghost")?.style.top === "750px"');
      await press('Escape');
      await wait('!document.querySelector(".dw-pool-drag-ghost") && !document.querySelector(".dw-grid-ghost")');
      await mouse('mouseReleased', arrangeSrc, 0);
      assert.equal(await writes('set_subtask_schedule'), 0, 'Escape cancel must not schedule subtask');
      // 3) Drag to timeline and drop -> commits exact snapped schedule
      await mouse('mouseMoved', arrangeSrc, 0);
      await mouse('mousePressed', arrangeSrc, 1);
      await mouse('mouseMoved', { x: arrangeSrc.x + 16, y: arrangeSrc.y }, 1);
      await mouse('mouseMoved', dropTarget, 1);
      await wait('document.querySelector(".dw-grid-ghost")?.style.top === "750px"');
      await mouse('mouseReleased', dropTarget, 0);
      await wait('document.querySelector(".dw-progress-val")?.textContent?.trim() === "0/2"');
      assert.equal(await writes('set_subtask_schedule'), 1);
      assert.deepEqual(await evaluate('audit.calls.findLast(x=>x.cmd==="set_subtask_schedule").args'), {
        taskId: 'audit-task',
        subtaskId: 'A',
        schedule: { date: '2026-10-01', startMin: 750, duration: 30 },
      });
      // Return subtask to flex list and verify single-click quick schedule still works
      await click('.dw-events-layer .dw-event-block button[aria-label^="退回全天/多日任务"]');
      await wait('document.querySelector(".dw-subtask-arrange") && document.querySelector(".dw-progress-val")?.textContent?.trim() === "0/1"');
      await click('.dw-subtask-arrange');
      await wait('document.querySelector(".dw-progress-val")?.textContent?.trim() === "0/2"');
      assert.equal(await count('.dw-timeline-empty'), 0, 'scheduled subtask must clear timeline empty card');
      assert.equal(await js(() => {
        const dot = document.querySelector('.dw-minical-cell[data-date="2026-10-01"] .dw-minical-dot');
        return Boolean(dot && !dot.classList.contains('is-flex'));
      }), true, 'scheduled subtask must upgrade mini-calendar dot to timeline');
      await click('.dw-events-layer .dw-event-block input[type=checkbox]');
      await wait('document.querySelector(".dw-progress-val")?.textContent?.trim() === "1/2"');

      await click('.dw-step-group button[aria-label="后一天"]');
      await wait('[...document.querySelectorAll(".dw-step-group button")].some(b => b.textContent.trim() === "回到今天")');
      const dayHeaderOther = await js(() => {
        const heading = document.querySelector('.dw-canvas-heading').getBoundingClientRect();
        const progress = document.querySelector('.dw-progress-box').getBoundingClientRect();
        const prevBtn = document.querySelector('.dw-step-group button[aria-label="前一天"]').getBoundingClientRect();
        const nextBtn = document.querySelector('.dw-step-group button[aria-label="后一天"]').getBoundingClientRect();
        return { progressTop: progress.top, progressGap: progress.left - heading.right, prevRight: prevBtn.right, prevTop: prevBtn.top, nextRight: nextBtn.right, nextTop: nextBtn.top };
      });
      assert.ok(Math.abs(dayHeaderOther.progressGap - dayHeaderBefore.progressGap) < 0.5 && Math.abs(dayHeaderOther.progressTop - dayHeaderBefore.progressTop) < 0.5, `left progress box must stay anchored beside heading: before=${JSON.stringify(dayHeaderBefore)} other=${JSON.stringify(dayHeaderOther)}`);
      assert.ok(Math.abs(dayHeaderOther.prevRight - dayHeaderBefore.prevRight) < 0.5 && Math.abs(dayHeaderOther.prevTop - dayHeaderBefore.prevTop) < 0.5, 'prev arrow must not shift when today button appears');
      assert.ok(Math.abs(dayHeaderOther.nextRight - dayHeaderBefore.nextRight) < 0.5 && Math.abs(dayHeaderOther.nextTop - dayHeaderBefore.nextTop) < 0.5, 'next arrow must not shift when today button appears');

      // Also verify stability at minimum desktop window width (960x640)
      await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
      const narrowOther = await js(() => {
        const header = document.querySelector('.dw-canvas-header');
        const prevBtn = document.querySelector('.dw-step-group button[aria-label="前一天"]').getBoundingClientRect();
        const nextBtn = document.querySelector('.dw-step-group button[aria-label="后一天"]').getBoundingClientRect();
        return { overflow: header.scrollWidth > header.clientWidth + 1, prevRight: prevBtn.right, prevTop: prevBtn.top, nextRight: nextBtn.right, nextTop: nextBtn.top };
      });
      assert.equal(narrowOther.overflow, false, 'header must not overflow at 960px');
      await byText('.dw-canvas-header .dw-step-group button', '回到今天');
      await wait('![...document.querySelectorAll(".dw-canvas-header .dw-step-group button")].some(b => b.textContent.trim() === "回到今天")');
      const narrowToday = await js(() => {
        const prevBtn = document.querySelector('.dw-step-group button[aria-label="前一天"]').getBoundingClientRect();
        const nextBtn = document.querySelector('.dw-step-group button[aria-label="后一天"]').getBoundingClientRect();
        return { prevRight: prevBtn.right, prevTop: prevBtn.top, nextRight: nextBtn.right, nextTop: nextBtn.top };
      });
      assert.ok(Math.abs(narrowToday.prevRight - narrowOther.prevRight) < 0.5 && Math.abs(narrowToday.prevTop - narrowOther.prevTop) < 0.5, '960px prev arrow must stay stable');
      assert.ok(Math.abs(narrowToday.nextRight - narrowOther.nextRight) < 0.5 && Math.abs(narrowToday.nextTop - narrowOther.nextTop) < 0.5, '960px next arrow must stay stable');

      await click('.dw-step-group button[aria-label="后一天"]');
      await byText('.dw-view-switch button', '月');
      await wait('[...document.querySelectorAll(".dw-canvas-header .dw-step-group button")].some(b => b.textContent.trim() === "回到今天")');
      await byText('.dw-canvas-header .dw-step-group button', '回到今天');
      await wait('![...document.querySelectorAll(".dw-canvas-header .dw-step-group button")].some(b => b.textContent.trim() === "回到今天")');
      assert.equal(await evaluate('document.querySelector(".dw-month-day-progress")?.textContent?.trim()'), '1/2', 'month progress matches day including scheduled subtasks');
      assert.equal(await count('.dw-month-day-panel .dw-woven-item'), 1, 'scheduled subtasks remain nested in the month list');
      log('DAY_HEADER_AND_SUBTASK_PROGRESS',{leftProgress:true,scheduledSubtaskCounted:true,emptyCleared:true,todayBtnHiddenOnToday:true,stableAt1280And960:true,monthProgressMatches:true});

      await switchWindow('?postpone=dark');
      const action = 'button[aria-label="推迟一天"]';
      const timeline = '.dw-event-block:not([aria-label^="子任务："])';
      const child = '.dw-event-block[aria-label^="子任务：Scheduled child"]';
      const getFlexButton = title => js((name, s) => [...document.querySelectorAll('.dw-allday-chip')]
        .find(el=>el.querySelector('.dw-allday-chip-title')?.textContent===name)?.querySelector(s)?.focus(), title, action);
      const toast = text => wait(`document.querySelector('.dw-toast')?.textContent.includes(${JSON.stringify(text)})`);
      const undo = () => pointerByText('.dw-toast-undo', '撤销Ctrl+Z');
      const changeDay = label => click(`.dw-canvas-header .dw-step-group button[aria-label="${label}"]`);
      const last = cmd => js(c=>audit.calls.findLast(x=>x.cmd===c)?.args,cmd);
      const has = sel => `document.querySelector(${JSON.stringify(sel)})`;
      await wait(`location.search === '?postpone=dark' && ${has(`${timeline} ${action}`)} && ${has(`${child} ${action}`)}`);
      assert.equal(await evaluate('document.documentElement.dataset.theme'), 'dark');
      assert.equal(await count(`.dw-event-block[aria-label^="子任务：Completed child"] ${action}`), 0);
      assert.equal(await count(`.dw-pool-list ${action}`), 0);
      assert.equal(await count(`.dw-allday-chip ${action}`), 2, 'only unfinished single-day flex chips offer postpone');

      await fault('update_task',true);
      await pointerByText(`${timeline} ${action}`, '');
      await toast('推迟任务失败');
      assert.equal(await count(`${timeline} ${action}`), 1);
      assert.equal(await count('.dw-toast-undo'), 0);
      await fault('update_task',false);
      await defer('update_task');
      await pointerByText(`${timeline} ${action}`, '');
      await click(`${timeline} ${action}`);
      assert.equal(await writes('update_task'), 2, 'two activations during the same pending save must only write once');
      await release('update_task');
      await wait(`!${has(timeline)}`);
      const timed = await last('update_task');
      assert.equal(timed.taskId, 'audit-task');
      assert.deepEqual([timed.input.mode,timed.input.date,timed.input.startMin,timed.input.duration], ['timeline','2026-10-02',607,61]);
      await changeDay('后一天');
      await wait(has(`${timeline} ${action}`));
      await pointerByText(`${timeline} ${action}`, '');
      await toast('10月3日');
      assert.equal((await last('update_task')).input.date, '2026-10-03', 'the same task can be postponed again from its new date');
      await undo();
      await wait(has(timeline));
      assert.equal((await last('update_task')).input.date, '2026-10-02');
      await changeDay('前一天');

      await getFlexButton('All-day task');
      assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), '推迟一天');
      await press('Enter');
      await toast('已将「All-day task」推迟');
      const allDay = await last('update_task');
      assert.equal(allDay.taskId, 'all-day');
      assert.deepEqual([allDay.input.mode,allDay.input.date,allDay.input.dateStart,allDay.input.dateEnd], ['flex','2026-10-02','2026-10-02','2026-10-02']);
      assert.equal(await count('.dw-drawer-right'), 0, 'keyboard should not open the parent card');
      await undo();
      await toast('已撤销推迟安排');
      await getFlexButton('Single-day parent');
      await press('Enter');
      await toast('请先调整或取消子任务');
      assert.equal(await writes('update_task'), 6, 'a parent with scheduled children must not be written');

      const parent = await evaluate('audit.snap.tasks.find(t=>t.id==="parent")');
      await pointerByText(`${child} ${action}`, '');
      await toast('已将「Scheduled child」推迟');
      assert.deepEqual(await last('set_subtask_schedule'), {taskId:'parent',subtaskId:'move',schedule:{date:'2026-10-02',startMin:720,duration:30}});
      const movedParent = structuredClone(parent);
      movedParent.subtasks[0].schedule.date = '2026-10-02';
      assert.deepEqual(await evaluate('audit.snap.tasks.find(t=>t.id==="parent")'), movedParent);
      await undo();
      await toast('已撤销时间安排变更');
      assert.deepEqual(await evaluate('audit.snap.tasks.find(t=>t.id==="parent")'), parent);
      await pointerByText(`${child} ${action}`, '');
      await wait(`!${has(child)}`);
      await changeDay('后一天');
      await wait(has(`${child} ${action}`));
      await pointerByText(`${child} ${action}`, '');
      await toast('次日超出父任务的日期范围');
      assert.equal(await writes('set_subtask_schedule'), 3, 'out-of-range postpone must not write');
      assert.equal(await writes('update_task'), 6, 'a child postpone must not update a parent task');
      await byText('.dw-view-switch button', '月');
      await wait(has(`.dw-woven-list .dw-woven-item:not(.dw-woven-flex-item) ${action}`));
      await pointerByText(`.dw-woven-list .dw-woven-item:not(.dw-woven-flex-item) ${action}`, '');
      await toast('10月3日');
      assert.equal((await last('update_task')).input.date, '2026-10-03');
      log('POSTPONE_SINGLE_DAY',{timeline:true,repeatPostpone:true,allDay:true,monthSidebar:true,childOnly:true,undo:true,protectedRange:true,failedSave:true,noDuplicate:true,keyboard:true});
    }
    if(mode==='navigation') {
      await rpc('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
      const navigationWrites = () => js(() => audit.calls.filter(({cmd}) => /^(create_|update_|set_ui_setting|upsert_|delete_|purge_|restore_|empty_)/.test(cmd)));
      const step = label => pointerByText(`.dw-history-nav button[aria-label="${label}"]:enabled`, '');
      const setScroll = (sel, target) => js((s, y) => {
        const el = document.querySelector(s);
        if (!el) throw Error(`Missing scroll container: ${s}`);
        const max = el.scrollHeight - el.clientHeight;
        if (max <= 40) throw Error(`Scroll container does not overflow (${s}): scrollHeight=${el.scrollHeight}, clientHeight=${el.clientHeight}`);
        const applied = Math.min(y, max);
        el.scrollTop = applied;
        return Math.round(el.scrollTop);
      }, sel, target);
      const getScroll = sel => js(s => {
        const el = document.querySelector(s);
        if (!el) throw Error(`Missing scroll container: ${s}`);
        return Math.round(el.scrollTop);
      }, sel);
      const assertScrollNear = (actual, expected, msg) => {
        assert.ok(Math.abs(actual - expected) <= 4, `${msg}: expected ~${expected}, got ${actual}`);
      };

      const clickContains = (sel, text) => js((s, t) => {
        const el = [...document.querySelectorAll(s)].find(b => b.textContent.includes(t));
        if (!el) throw Error(`Missing button "${t}" in ${s}`);
        el.click();
      }, sel, text);
      const beforeWrites = await navigationWrites();
      await wait('document.querySelector(".dw-timeline-scroll") && document.querySelector(".dw-pool-list")');

      // 1) Workbench day view: scroll timeline + switch left panel to 未来 & scroll it
      const dayTarget = await setScroll('.dw-timeline-scroll', 680);
      await clickContains('.dw-pool-tabs button', '未来');
      await wait('document.querySelector(".dw-upcoming-list")');
      const upcomingTarget = await setScroll('.dw-upcoming-list', 160);

      // 2) Switch to Insights -> switch to 未来安排 & scroll down
      await click('button[aria-label="多维看板"]');
      await wait('document.querySelector(".dw-insights-container")');
      await clickContains('[aria-label="看板视角"] button', '未来安排');
      await wait('document.querySelector(\'[aria-label="看板视角"] button.is-active\')?.textContent.includes("未来安排")');
      const insightsTarget = await setScroll('.dw-module-body', 420);

      // 3) Click 日程 directly (NOT Back!) -> must restore day timeline scroll AND left panel tab + scroll
      await click('button[aria-label="日程"]');
      await wait('document.querySelector(".dw-timeline-scroll") && document.querySelector(".dw-upcoming-list")');
      assertScrollNear(await getScroll('.dw-timeline-scroll'), dayTarget, 'direct click back to 日程 must restore day timeline scroll');
      assertScrollNear(await getScroll('.dw-upcoming-list'), upcomingTarget, 'direct click back to 日程 must restore left panel upcoming scroll');

      // 4) Click 多维看板 directly (NOT Back!) -> must restore 未来安排 mode AND scroll position
      await click('button[aria-label="多维看板"]');
      await wait('document.querySelector(".dw-insights-container")');
      await pause(60);
      assert.ok(await evaluate('document.querySelector(\'[aria-label="看板视角"] button.is-active\')?.textContent.includes("未来安排")'), 'direct click to 看板 must restore boardMode');
      assertScrollNear(await getScroll('.dw-module-body'), insightsTarget, 'direct click to 看板 must restore scrollTop');

      // 5) AllTasksView: switch tab, filter search, scroll -> switch away -> click back directly
      await click('button[aria-label="全部任务管理"]');
      await wait('document.querySelector(".dw-task-row")');
      await clickContains('.dw-tab-group button', '未完成');
      await js(() => {
        const input = document.querySelector('.dw-search-wrap input');
        input.focus();
      });
      await type('Nav');
      await wait('document.querySelector(".dw-search-wrap input")?.value === "Nav"');
      const tasksTarget = await setScroll('.dw-module-body', 260);

      // 6) RecurringView: switch to 已归档, scroll
      await click('button[aria-label="重复规则"]');
      await wait('document.querySelector(".dw-recurring-card")');
      await clickContains('.dw-tab-group button', '已归档');
      await wait('document.querySelector(".dw-recurring-card.is-archived")');
      const recurringTarget = await setScroll('.dw-module-body', 220);

      // 7) TrashView: scroll
      await click('button[aria-label="回收站"]');
      await wait('document.querySelector(".dw-task-row")');
      const trashTarget = await setScroll('.dw-module-body', 240);

      // 8) SettingsView: continuous layout + collapsible tree nav + right dot minimap + scroll-spy + keyboard + geometry
      await click('button[aria-label="设置"]');
      await wait('document.querySelector(".dw-settings-nav") && document.querySelector(".dw-settings-stack") && document.querySelector(".dw-settings-minimap")');
      const allSections = ['appearance', 'holidays', 'tags', 'timeline', 'floating', 'pomodoro', 'notifications', 'system', 'mcp', 'data', 'about'];
      assert.equal(
        await evaluate('document.querySelectorAll(".dw-settings-section").length'),
        allSections.length,
        'all settings sections must stay continuously mounted',
      );
      assert.equal(
        await evaluate('document.querySelectorAll(".dw-settings-dot-btn").length'),
        allSections.length,
        'right-edge minimap must render one dot per section',
      );
      for (const sec of allSections) {
        await click(`.dw-settings-nav-item[data-settings-section="${sec}"]`);
        await wait(`document.querySelector('.dw-settings-nav-item[data-settings-section="${sec}"].is-active') && document.querySelector('.dw-settings-dot-btn[data-settings-dot="${sec}"].is-active')`);
        const geo = await js(() => {
          const content = document.querySelector('.dw-settings-content');
          const nav = document.querySelector('.dw-settings-nav');
          const indicator = document.querySelector('.dw-settings-nav-indicator.is-ready');
          return {
            navW: nav.getBoundingClientRect().width,
            contentScrollW: content.scrollWidth,
            contentClientW: content.clientWidth,
            hasIndicator: Boolean(indicator),
          };
        });
        assert.ok(geo.navW >= 150 && geo.hasIndicator && geo.contentScrollW <= geo.contentClientW + 1, `settings section ${sec} overflowed: ${JSON.stringify(geo)}`);
      }
      // Collapsing the left nav group must leave all content sections mounted.
      await click('.dw-settings-nav-group-btn[data-settings-group="schedule"]');
      await wait('document.querySelector(".dw-settings-nav-group-btn[data-settings-group=\\"schedule\\"]")?.getAttribute("aria-expanded") === "false"');
      assert.equal(await evaluate('document.querySelectorAll(".dw-settings-section").length'), allSections.length, 'collapsing sidebar group must not unmount settings sections');
      await click('.dw-settings-nav-group-btn[data-settings-group="schedule"]');
      await wait('document.querySelector(".dw-settings-nav-group-btn[data-settings-group=\\"schedule\\"]")?.getAttribute("aria-expanded") === "true"');
      // Right-edge dot focus/hover preview card + click jump
      await js(() => document.querySelector('.dw-settings-dot-btn[data-settings-dot="floating"]')?.focus());
      await wait('document.querySelector(".dw-settings-minimap-preview-index")?.textContent?.trim() === "5 / 11"');
      await click('.dw-settings-dot-btn[data-settings-dot="floating"]');
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"floating\\"].is-active")');
      await js(() => document.querySelector('.dw-settings-dot-btn[data-settings-dot="floating"]')?.blur());

      await click('.dw-settings-nav-item[data-settings-section="tags"]');
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"tags\\"].is-active")');
      await js(() => document.querySelector('.dw-settings-nav-item[data-settings-section="tags"]')?.focus());
      await press('ArrowDown');
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"timeline\\"].is-active")');
      await press('ArrowUp');
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"tags\\"].is-active")');
      // Manual scroll-spy must sync active nav node when scrolling without clicking
      await js(() => {
        const el = document.querySelector('.dw-module-body');
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }));
        el.scrollTop = el.scrollHeight;
      });
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"about\\"].is-active")');
      const timelineOffset = await js(() => {
        const c = document.querySelector('.dw-module-body');
        const sec = document.querySelector('.dw-settings-section[data-settings-section="timeline"]');
        return Math.round(c.scrollTop + (sec.getBoundingClientRect().top - c.getBoundingClientRect().top) - 16);
      });
      const settingsTarget = await setScroll('.dw-module-body', timelineOffset);
      await wait('document.querySelector(".dw-settings-nav-item[data-settings-section=\\"timeline\\"].is-active")');

      // 9) Direct re-entries across all modules via IconRail must restore each page's previous position & filters
      await click('button[aria-label="全部任务管理"]');
      await wait('document.querySelector(".dw-task-row")');
      assert.ok(await evaluate('document.querySelector(".dw-tab-group button.is-active")?.textContent.includes("未完成")'), '全部任务 must restore active tab');
      assert.equal(await evaluate('document.querySelector(".dw-search-wrap input")?.value'), 'Nav', '全部任务 must restore search');
      assertScrollNear(await getScroll('.dw-module-body'), tasksTarget, '全部任务 must restore scrollTop');

      await click('button[aria-label="重复规则"]');
      await wait('document.querySelector(".dw-recurring-card.is-archived")');
      assert.ok(await evaluate('document.querySelector(".dw-tab-group button.is-active")?.textContent.includes("已归档")'), '重复规则 must restore archived tab');
      assertScrollNear(await getScroll('.dw-module-body'), recurringTarget, '重复规则 must restore scrollTop');

      await click('button[aria-label="回收站"]');
      await wait('document.querySelector(".dw-task-row")');
      assertScrollNear(await getScroll('.dw-module-body'), trashTarget, '回收站 must restore scrollTop');

      await click('button[aria-label="设置"]');
      await wait('document.querySelector(".dw-settings-stack")');
      assert.ok(await evaluate('Boolean(document.querySelector(\'.dw-settings-nav-item[data-settings-section="timeline"].is-active\'))'), '设置 must restore active section');
      assertScrollNear(await getScroll('.dw-module-body'), settingsTarget, '设置 must restore scrollTop');

      // 10) Workbench Month view & History Back/Forward across dates in Day view
      await click('button[aria-label="日程"]');
      await wait('document.querySelector(".dw-timeline-scroll")');
      assertScrollNear(await getScroll('.dw-timeline-scroll'), dayTarget, '日程 must still preserve day scroll after visiting all modules');

      // Day 10-01 -> Day 10-02 (scroll to 140) -> Back (restores dayTarget) -> Forward (restores 140)
      await click('.dw-step-group button[aria-label="后一天"]');
      await wait('document.querySelector(".dw-canvas-title")?.textContent.includes("10月2日")');
      const day2Target = await setScroll('.dw-timeline-scroll', 140);
      await step('后退');
      await wait('document.querySelector(".dw-canvas-title")?.textContent.includes("10月1日")');
      assertScrollNear(await getScroll('.dw-timeline-scroll'), dayTarget, 'Back between day dates must restore previous day scroll');
      await step('前进');
      await wait('document.querySelector(".dw-canvas-title")?.textContent.includes("10月2日")');
      assertScrollNear(await getScroll('.dw-timeline-scroll'), day2Target, 'Forward between day dates must restore next day scroll');

      // Month view: scroll woven list -> leave to Insights -> return directly to 日程 (Month view)
      await byText('.dw-view-switch button', '月');
      await wait('document.querySelector(".dw-month-weeks") && document.querySelector(".dw-woven-list")');
      await click('.dw-month-cell[data-date="2026-10-01"]');
      await wait('document.querySelector(".dw-month-cell.is-selected")?.dataset.date === "2026-10-01"');
      const wovenTarget = await setScroll('.dw-woven-list', 180);
      await click('button[aria-label="多维看板"]');
      await wait('document.querySelector(".dw-insights-container")');
      await pause(60);
      assertScrollNear(await getScroll('.dw-module-body'), insightsTarget, '看板 must still keep its scroll after month visit');
      await click('button[aria-label="日程"]');
      await wait('document.querySelector(".dw-month-weeks") && document.querySelector(".dw-woven-list")');
      assertScrollNear(await getScroll('.dw-woven-list'), wovenTarget, 'direct click back to 日程 (月视图) must restore left woven list scroll');

      // Back to 看板 must ALSO restore 看板 position
      await step('后退');
      await wait('document.querySelector(".dw-insights-container")');
      await pause(60);
      assertScrollNear(await getScroll('.dw-module-body'), insightsTarget, 'Back to 看板 must restore scrollTop');

      // 11) Sticky parent headers when expanding long subtask lists in Day & Month left panels (light + dark)
      await click('button[aria-label="日程"]');
      await wait('document.querySelector(".dw-month-weeks") && document.querySelector(".dw-woven-list")');
      const verifySticky = async (listSel, cardSel, headSel, label) => {
        const toggleSel = `${cardSel} .dw-all-task-subtasks > button`;
        await wait(`document.querySelector('${toggleSel}')`);
        await click(toggleSel);
        await wait(`document.querySelector('${cardSel} .dw-all-task-subtasks-list')`);
        for (const theme of ['light', 'dark']) {
          const metrics = await js((t, lSel, cSel, hSel, tSel) => {
            document.documentElement.dataset.theme = t;
            const list = document.querySelector(lSel);
            const card = document.querySelector(cSel);
            const head = card.querySelector(hSel);
            const toggle = card.querySelector(tSel);
            const rows = card.querySelectorAll('.dw-all-task-subtasks-list .dw-sortable-subtask-row');
            const lastRow = rows[rows.length - 1];
            const cardStart = list.scrollTop + card.getBoundingClientRect().top - list.getBoundingClientRect().top;
            list.scrollTop = Math.max(0, cardStart + card.offsetHeight - list.clientHeight + 2);
            const lr = list.getBoundingClientRect();
            const cr = card.getBoundingClientRect();
            const hr = head.getBoundingClientRect();
            const tr = toggle.getBoundingClientRect();
            const rr = lastRow.getBoundingClientRect();
            const headStyle = getComputedStyle(head);
            const toggleStyle = getComputedStyle(toggle);
            const headBg = headStyle.backgroundColor;
            const toggleBg = toggleStyle.backgroundColor;
            const isOpaque = bg => {
              if (!bg || bg === 'transparent') return false;
              if (bg.startsWith('rgb(')) return true;
              if (bg.startsWith('rgba(')) return !bg.endsWith(', 0)');
              if (/^(oklch|oklab|lab|lch|color)\(/.test(bg)) return !/\/\s*0(?:\.0+)?\s*\)$/.test(bg);
              return false;
            };
            return {
              scrollTop: Math.round(list.scrollTop),
              headPinned: Math.abs(hr.top - lr.top) <= 1.5,
              toggleDocked: Math.abs(tr.top - hr.bottom) <= 1.5,
              lastRowBelowSticky: rr.top >= tr.bottom - 1 && rr.bottom <= lr.bottom + 2,
              headOpaque: isOpaque(headBg),
              toggleOpaque: isOpaque(toggleBg),
              headBg,
              toggleBg,
              headPos: headStyle.position,
              togglePos: toggleStyle.position,
              crTop: cr.top,
              crBottom: cr.bottom,
              hrTop: hr.top,
              lrTop: lr.top,
              trTop: tr.top,
              hrBottom: hr.bottom,
            };
          }, theme, listSel, cardSel, headSel, toggleSel);
          assert.ok(metrics.scrollTop > 40, `${label} (${theme}) must actually scroll: ${JSON.stringify(metrics)}`);
          assert.equal(metrics.headPinned, true, `${label} (${theme}) head must stay sticky at list top: ${JSON.stringify(metrics)}`);
          assert.equal(metrics.toggleDocked, true, `${label} (${theme}) toggle must dock flush beneath head: ${JSON.stringify(metrics)}`);
          assert.equal(metrics.headOpaque && metrics.toggleOpaque, true, `${label} (${theme}) sticky surfaces must be opaque: ${JSON.stringify(metrics)}`);
        }
        await js(() => { document.documentElement.dataset.theme = 'light'; });
        await click(toggleSel);
        await wait(`!document.querySelector('${cardSel} .dw-all-task-subtasks-list')`);
        const afterCollapse = await js((lSel, cSel) => {
          const lr = document.querySelector(lSel).getBoundingClientRect();
          const cr = document.querySelector(cSel).getBoundingClientRect();
          return cr.top >= lr.top - 1 && cr.bottom <= lr.bottom + 1;
        }, listSel, cardSel);
        assert.equal(afterCollapse, true, `${label} collapsed card must remain visible after collapsing from scrolled subtasks`);
      };

      // Verify Month view sticky parent header
      await verifySticky('.dw-woven-list', '.dw-woven-flex-item', '.dw-woven-flex-top', 'Month flex sticky');

      // Switch to Day view and verify pinned top All-Day bar + subtask popover + no left flex section, then verify Week view
      await byText('.dw-view-switch button', '日');
      await wait('document.querySelector(".dw-day-allday-bar")');
      assert.equal(await count('.dw-left-panel .dw-flex-section'), 0, 'left panel flex section must be removed in day view');
      await click('.dw-day-allday-bar .dw-allday-sub-btn');
      await wait('document.querySelector(".dw-allday-sub-popover .dw-all-task-subtasks-list")');
      await press('Escape');
      await wait('!document.querySelector(".dw-allday-sub-popover")');

      await byText('.dw-view-switch button', '周');
      await wait('document.querySelector(".dw-week-scroll") && document.querySelectorAll(".dw-week-day-head").length === 7');
      const weekAlign = await js(() => {
        const heads = [...document.querySelectorAll('.dw-week-day-head')].map(el => el.getBoundingClientRect());
        const adCols = [...document.querySelectorAll('.dw-week-allday-bg-col')].map(el => el.getBoundingClientRect());
        const dayCols = [...document.querySelectorAll('.dw-week-col')].map(el => el.getBoundingClientRect());
        const maxDrift = Math.max(
          ...heads.map((h, i) => Math.max(
            Math.abs(h.x - adCols[i].x),
            Math.abs(h.width - adCols[i].width),
            Math.abs(h.x - dayCols[i].x),
            Math.abs(h.width - dayCols[i].width),
          )),
        );
        return { headCount: heads.length, maxDrift };
      });
      assert.equal(weekAlign.headCount, 7);
      assert.ok(weekAlign.maxDrift < 1, `Week columns must align within 1px, got ${weekAlign.maxDrift}`);

      await rpc('Emulation.setDeviceMetricsOverride', {width:960,height:640,deviceScaleFactor:1,mobile:false});
      await wait('document.querySelector(".dw-week-panel-toggle").offsetWidth > 0');
      assert.ok(await js(() => {
        const scroll = document.querySelector('.dw-week-scroll');
        const heads = [...document.querySelectorAll('.dw-week-day-head')];
        return scroll.scrollWidth <= scroll.clientWidth + 1 &&
          heads.every(h => h.getBoundingClientRect().right <= innerWidth + 0.5) &&
          getComputedStyle(document.querySelector('.dw-left-panel')).visibility === 'hidden';
      }), 'all seven days must fit the minimum window before opening the task panel');
      await click('.dw-week-panel-toggle');
      await wait('document.querySelector(".dw-week-panel-toggle").ariaExpanded === "true"');
      await press('Escape');
      await wait('document.querySelector(".dw-week-panel-toggle").ariaExpanded === "false"');
      await rpc('Emulation.setDeviceMetricsOverride', {width:1280,height:800,deviceScaleFactor:1,mobile:false});
      await wait('getComputedStyle(document.querySelector(".dw-left-panel")).visibility === "visible"');

      assert.deepEqual(await navigationWrites(), beforeWrites);
      log('NAVIGATION_VIEW_MEMORY', {
        directWorkbenchInsightsLoop: true,
        allTasks: true,
        recurring: true,
        trash: true,
        settings: true,
        monthWovenList: true,
        dayDateHistoryBackForward: true,
        stickySubtaskHeadersLightAndDark: true,
        navigationWrites: 0,
      });
    }
    assert.deepEqual(errors.map(e=>e.exception?.description||e.text),[]);
  } finally {if(ws)ws.close();if(chrome)chrome.kill();await vite.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
