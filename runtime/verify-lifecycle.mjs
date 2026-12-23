#!/usr/bin/env node
// node runtime/verify-lifecycle.mjs：仅使用一次性 HOME、发布包副本和假启动器；证据输出至 stdout。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor lifecycle-'));
const pkg = path.join(tmp, 'package');
const home = path.join(tmp, 'home');
const apps = path.join(home, '.local/share/applications');
const dest = path.join(home, '.local/share/codex-session-monitor');
const desktop = path.join(apps, 'chatgpt.desktop');
const legacy = path.join(apps, 'codex-desktop.desktop');
const launcher = path.join(dest, 'launch-codex-session-monitor');
const install = path.join(pkg, 'runtime/install-user-integration.sh');
const uninstall = path.join(pkg, 'runtime/uninstall-user-integration.sh');
const localUninstall = path.join(dest, 'uninstall-user-integration.sh');
const source = path.join(tmp, 'official/chatgpt.desktop');
const fake = path.join(tmp, 'fake chatgpt');
const node = path.join(tmp, 'node wrapper');
const payload = ['dist/codex-session-monitor.js', 'runtime/adapter-26.1212.42035.js', 'runtime/agent.mjs'];
const env = {
  HOME: home, PATH: '/usr/bin:/bin', XDG_STATE_HOME: path.join(tmp, 'state'),
  CODEX_MONITOR_OFFICIAL_DESKTOP: source, CODEX_MONITOR_CODEX_BIN: fake,
  CODEX_MONITOR_NODE: node, CODEX_MONITOR_CDP_PORT: '19229',
  REAL_NODE: process.execPath, ARGS: path.join(tmp, 'args'), AGENT_PID: path.join(tmp, 'agent-pid'),
};
const template = `[Desktop Entry]
Name=ChatGPT
Name[zh_CN]=官方客户端
Comment=ChatGPT by OpenAI
GenericName=AI assistant
Exec=chatgpt %U
Icon=chatgpt
Type=Application
StartupNotify=true
Categories=Utility;Development;
MimeType=x-scheme-handler/codex;x-scheme-handler/https;text/csv;
Actions=new;other;

[Desktop Action new]
Name=New Window
Exec=/usr/bin/chatgpt --new-window %F

[Desktop Action other]
Name=Other
Exec=/usr/bin/other --check
`;
const read = file => fs.readFileSync(file, 'utf8');
function run(script, {args = [], status = 0, reject = false, environment = env} = {}) {
  const res = spawnSync('/bin/bash', [script, ...args], {
    cwd: tmp, env: environment, encoding: 'utf8', timeout: 12000,
  });
  if (res.error) throw res.error;
  assert.equal(res.signal, null);
  if (reject) assert.notEqual(res.status, 0, `未拒绝冲突：${script}`);
  else assert.equal(res.status, status, `${script}: ${res.stderr}`);
}
const results = {fakeCodexOnly: true, desktop: 'chatgpt.desktop', ports: []};
try {
  for (const name of [...payload, 'runtime/install-user-integration.sh', 'runtime/uninstall-user-integration.sh']) {
    const target = path.join(pkg, name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(path.join(root, name), target);
  }
  for (const dir of [apps, dest, path.dirname(source)]) fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(legacy, '[Desktop Entry]\nExec=/opt/codex-desktop/start.sh %u\n');
  const oldDesktop = read(legacy);
  fs.writeFileSync(source, template);
  fs.writeFileSync(node, `#!/bin/bash
if [[ $1 == */agent.mjs ]]; then echo "$$" > "$AGENT_PID"; fi
exec "$REAL_NODE" "$@"
`, {mode: 0o700});
  fs.writeFileSync(fake, `#!/bin/bash
set -eu
printf '%s\\0' "$@" > "$ARGS"
if [[ $1 == --remote-debugging-address=* ]]; then
  log="$XDG_STATE_HOME/codex-session-monitor/agent-\${2#*=}.jsonl"
  for i in {1..100}; do
    if [[ -f $log ]] && grep -q 'agent-ready' "$log"; then break; fi
    sleep 0.03
  done
fi
exit 17
`, {mode: 0o700});

  // 连旧标识、断链和同名启动器也不能被冒领。只在临时 HOME 测试冲突。
  for (const file of [desktop, launcher, path.join(dest, payload[2])]) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, 'X-Codex-Session-Monitor=1\nuser-owned\n');
    run(install, {reject: true});
    run(uninstall);
    assert.match(read(file), /user-owned/);
    fs.unlinkSync(file);
  }
  fs.symlinkSync(path.join(tmp, 'missing'), desktop);
  run(install, {reject: true});
  assert.ok(fs.lstatSync(desktop).isSymbolicLink());
  fs.unlinkSync(desktop);
  fs.symlinkSync(path.dirname(source), path.join(dest, 'dist'));
  run(install, {reject: true});
  assert.deepEqual(fs.readdirSync(path.dirname(source)), ['chatgpt.desktop']);
  fs.unlinkSync(path.join(dest, 'dist'));
  fs.writeFileSync(source, oldDesktop);
  run(install, {reject: true});
  assert.ok(!fs.existsSync(launcher));
  fs.writeFileSync(source, template);
  const agent = path.join(pkg, payload[2]);
  fs.appendFileSync(agent, '// modified');
  run(install, {reject: true});
  fs.copyFileSync(path.join(root, payload[2]), agent);
  assert.ok(!fs.existsSync(desktop));

  run(install);
  run(install);
  assert.deepEqual(fs.readdirSync(apps).sort(), ['chatgpt.desktop', 'codex-desktop.desktop']);
  const expected = template.replace('Exec=chatgpt ', `X-Codex-Session-Monitor=1\nExec="${launcher}" `)
    .replace('Exec=/usr/bin/chatgpt ', `Exec="${launcher}" `);
  assert.equal(read(desktop), expected);
  run(launcher, {args: [], environment: {...env, CODEX_MONITOR_CODEX_BIN: 'chatgpt'}, status: 2});
  assert.ok(!fs.existsSync(env.ARGS));
  const validator = '/usr/bin/desktop-file-validate';
  if (fs.existsSync(validator)) {
    const validation = spawnSync(validator, [desktop], {env, cwd: tmp, encoding: 'utf8'});
    assert.equal(validation.status, 0, validation.stdout + validation.stderr);
    results.desktopValidated = true;
  }
  assert.equal(read(source), template);
  assert.equal(read(legacy), oldDesktop);
  assert.ok(!read(launcher).includes(pkg));
  assert.ok(read(launcher).includes(fake));
  for (const name of payload) {
    const target = path.join(dest, name);
    assert.ok(fs.lstatSync(target).isFile());
    assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(pkg, name)));
  }
  results.installAndReinstall = true;
  fs.appendFileSync(desktop, '# user edit\n');
  run(install, {reject: true});
  run(uninstall, {reject: true});
  assert.equal(read(desktop), expected + '# user edit\n');
  fs.writeFileSync(desktop, expected);
  results.conflictProtection = true;

  // 验证脱离源码包运行、保留 URL/文件参数和退出码，且不使用旧副本端口。
  fs.renameSync(pkg, pkg + '-offline');
  const launchEnv = {...env};
  delete launchEnv.CODEX_MONITOR_CODEX_BIN;
  delete launchEnv.CODEX_MONITOR_NODE;
  delete launchEnv.CODEX_MONITOR_OFFICIAL_DESKTOP;
  const args = ['--new-window', 'codex://threads/test?a=1&b=2', '/example path/文件.csv'];
  for (const inheritedPort of [undefined, '19229', '19239']) {
    const environment = {...launchEnv, CODEX_MONITOR_CDP_PORT: inheritedPort};
    run(launcher, {args, status: 17, environment});
    const [address, portArg, ...rest] = read(env.ARGS).split('\0').slice(0, -1);
    assert.equal(address, '--remote-debugging-address=127.0.0.1');
    assert.match(portArg, /^--remote-debugging-port=\d+$/);
    const port = Number(portArg.split('=')[1]);
    assert.ok(port > 0 && port <= 65535 && (port < 19229 || port > 19239));
    assert.deepEqual(rest, args);
    const log = path.join(env.XDG_STATE_HOME, 'codex-session-monitor', `agent-${port}.jsonl`);
    assert.ok(read(log).trim().split('\n').map(line => JSON.parse(line)).some(row =>
      row.event === 'agent-ready' && row.cdpPort === port && row.adapter === '26.1212.42035'));
    assert.ok(!fs.existsSync(`/proc/${Number(read(env.AGENT_PID))}`), 'agent 未随测试启动器退出');
    results.ports.push(port);
  }
  results.agentLogReady = true;
  results.remainingAgentProcesses = 0;
  fs.renameSync(node, node + '-offline');
  run(launcher, {args, status: 17, environment: launchEnv});
  assert.deepEqual(read(env.ARGS).split('\0').slice(0, -1), args);
  results.plainFallback = true;
  const unrelated = path.join(dest, 'runtime/keep.txt');
  fs.writeFileSync(unrelated, 'keep');
  run(localUninstall, {environment: launchEnv});
  for (const target of [desktop, launcher, localUninstall, ...payload.map(name => path.join(dest, name))]) {
    assert.ok(!fs.existsSync(target), `卸载残留：${target}`);
  }
  assert.equal(read(unrelated), 'keep');
  assert.equal(read(legacy), oldDesktop);
  assert.equal(read(source), template);
  fs.renameSync(pkg + '-offline', pkg);
  run(uninstall);
  results.standaloneUninstall = true;
  console.log(JSON.stringify(results, null, 2));
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}
