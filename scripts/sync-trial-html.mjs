import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, stat, mkdir, symlink, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const trial = resolve(desktop, '../stmc-map');
const backup = resolve(desktop, 'data/baseline-backup');
const htmlPath = '书架试标/地图标注.html';
const csvTest = 'tests/shelf-node-export.test.cjs';
const uiTest = 'tests/shelf-ui.test.cjs';
const edited = [csvTest, uiTest, htmlPath];
const version = '1.0.3';
const generated = '// 由 map-marker-tool/scripts/sync-trial-html.mjs 生成。';
const plainScript = /<script>([\s\S]*?)<\/script>/;
const modulePaths = {
  contracts: 'src/shared/contracts/index.js',
  map: 'src/shared/map/index.js',
  exportCore: 'src/shared/exports/index.js',
  geometry: 'src/shared/annotations/geometry.js',
  detector: 'src/shared/annotations/detector.js',
  layout: 'src/shared/annotations/layout.js',
  regions: 'src/shared/annotations/regions.js',
  presets: 'src/legacy/verifiedPresets.js',
};
const pageBindings = [
  'shelfGeometry, inMap, twiceArea, quadError, hitQuad, positiveInteger, polygonError, polygonsOverlap',
  'detectShelves, localFitMethods, runLocalFit, classifyLocalShelfFits',
  'shelvesInBox, moveShelfCenter, drawShelfRectangle, quickLayoutOptions, layoutShelves',
  'startIndex, shelfRegionHull, detectNaturalRegions, computeRegionHull, orderRegionShelves',
  'regionalShelfNaming, facePointIndices, pointNames, computeRegionalNumbering, planRegionMutation, migrateLegacyRegions',
  'applyVerifiedShelfBounds, applyVerifiedShelfNaming',
];
const digest = data => createHash('sha256').update(data).digest('hex');
const read = (base, file) => readFile(join(base, file), 'utf8');

function replaceExactly(text, needle, replacement, label = String(needle).slice(0, 80)) {
  assert.ok(needle, '缺少试标页改造位置：' + label);
  const matches = typeof needle === 'string' ? text.split(needle).length - 1
    : [...text.matchAll(new RegExp(needle.source, needle.flags.replace('g', '') + 'g'))].length;
  assert.equal(matches, 1, '未找到唯一的试标页改造位置：' + label);
  return text.replace(needle, () => replacement);
}

function viewerFunction(name) {
  return new RegExp('^  function ' + name + '\\([^\\n]*?\\)\\s*\\{[\\s\\S]*?^  \\}', 'm');
}

async function sharedScript() {
  const paths = Object.entries(modulePaths);
  const loaded = new Set();
  const blocks = [];
  const exported = new Set();
  for (const [name, file] of paths) {
    const names = name === 'regions' ? ['startIndex', 'shelfRegionHull'] : [];
    const origin = resolve(desktop, file);
    const source = (await readFile(origin, 'utf8'))
      .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];[ \t]*$/gm, (_match, bindings, ref) => {
        const modulePath = resolve(dirname(origin), ref);
        const dependency = paths.find(([, path]) => resolve(desktop, path) === modulePath)?.[0];
        assert.ok(loaded.has(dependency), '不支持的内联依赖：' + file + ' → ' + ref);
        assert.match(bindings, /^[\w,$\s]+$/);
        return 'const {' + bindings + '} = ' + dependency + ';';
      })
      .replace(/^export ((?:async )?function|class|const) (\w+)/gm, (_match, type, identifier) => {
        names.push(identifier);
        return type + ' ' + identifier;
      });
    assert.doesNotMatch(source, /^\s*(?:import|export)\s|<\/script\b/im, file);
    for (const identifier of names) {
      assert.ok(!exported.has(identifier), '共享符号重复：' + identifier);
      exported.add(identifier);
    }
    blocks.push('// ' + file + '\nconst ' + name + ' = (() => {\n' + source.trimEnd() +
      '\nreturn Object.freeze({ ' + names.join(', ') + ' });\n})();');
    loaded.add(name);
  }
  for (const binding of pageBindings.join(', ').split(', ')) {
    assert.ok(exported.has(binding), '共享模块缺少旧页接口：' + binding);
  }
  const body = '\n' + generated + '\nconst trialShared = (() => {\n' + blocks.join('\n\n') +
    '\nreturn Object.freeze({ ' + paths.map(([name]) => '...' + name).join(', ') +
    ' });\n})();\nconst {\n  ' + pageBindings.join(',\n  ') + '\n} = trialShared;\n';
  return '<script>' + body + '</script>';
}

const csvAdapter = `  function buildShelfNodeCsv(shelfList,exportDate,offsets={x:state.exportOffsetX,y:state.exportOffsetY}){
    if(shelfList.length>trialShared.MAX_CSV_SHELVES || !Number.isFinite(offsets?.x) || !Number.isFinite(offsets?.y)){
      return trialShared.buildShelfNodeCsv({shelves:shelfList,exportDate,offsetM:offsets});
    }
    const regionPrefixes=new Map(regions.map(region=>[region.id,region.prefix]));
    const shelves=shelfList.map(f=>{
      const group=regionPrefixes.get(numbering.byShelf.get(f.id)?.regionId);
      const positions=worldPoints(f);
      const naming=shelfNaming(f);
      const code=rackCode(f);
      const names=pointNames(f.corners,naming,code,state);
      const indices=naming?facePointIndices(f.corners,naming,state):[0,1,2,3];
      // v1.0.2 rounded the raw world position before applying the export offset.
      const nodes=indices.map(i=>({
        displayName:names[i] || (code || f.id)+'-'+cornerLabel(i),
        worldXY:positions[i].map(Number),
      }));
      return {group,nodes};
    });
    return trialShared.buildShelfNodeCsv({shelves,exportDate,offsetM:offsets});
  }`;

const backupHandler = `  function rawBackupValue(key){
    if(volatileKeys.has(key))return sessionCopies.get(key);
    try{return localStorage.getItem(key);}
    catch{return sessionCopies.get(key);}
  }
  function captureBackupShelf(f,lifecycle){
    const item={id:f.id,corners:f.corners,axis:f.axis,lifecycle};
    const saved=manualShelves[f.id];
    if(Object.hasOwn(f,'naming'))item.naming=f.naming;
    if(saved?.mergedInto)item.mergedInto=saved.mergedInto;
    if(saved?.removedRegionId)item.removedRegionId=saved.removedRegionId;
    if(f.reviewState)item.reviewState=f.reviewState;
    if(f.businessCode!=null)item.businessCode=f.businessCode;
    return item;
  }
  async function buildLegacyBackup(offsets){
    const bytes=state.buffer;
    const parse=trialShared.parseMap(bytes,{deltaBytes:scannedOffset});
    const keys=[reviewKey(),annotationKey(),exportOffsetKey(),'shelf-legacy-v1-backup/'+reviewKey()];
    const storage=Object.fromEntries(keys.map(key=>[key,rawBackupValue(key)]).filter(([,raw])=>raw!==undefined));
    const snapshot=structuredClone({
      shelves:[
        ...shelves.map(f=>captureBackupShelf(f,'active')),
        ...removed.map(f=>captureBackupShelf(f,'deleted')),
        ...mergedSources.map(f=>captureBackupShelf(f,'merged')),
      ],
      regions,maxRegionNumber,maxCreatedNumber,
    });
    const map={fileName:state.fileName,byteLength:bytes.byteLength,fnv1a32:trialShared.fnv1a32(bytes),
      sha256:null,contentId:mapKey,scannedOffset,parse};
    if(globalThis.crypto?.subtle){
      try{map.sha256=await trialShared.sha256Hex(bytes);}catch{ /* FNV-1a remains available. */ }
    }
    return {format:'legacy-backup',version:1,toolVersion:'${version}',detectorVersion:'1.0.0',
      map,storage,snapshot,exportOffset:{x:offsets.x,y:offsets.y}};
  }
  document.getElementById('exportLegacyBackupBtn').onclick=async ()=>{
    const status=document.getElementById('legacyBackupStatus');
    if(blockDraft()){
      status.textContent='请先确认或取消当前编辑。';
      return;
    }
    if(!mapKey || !Number.isSafeInteger(scannedOffset) || scannedOffset!==state.offsetDelta){
      status.textContent='请先加载完成的底图。';
      return;
    }
    const offsets=readExportOffsetInputs();
    if(!offsets.ok){
      status.textContent=EXPORT_OFFSET_ERROR;
      return;
    }
    status.textContent='正在生成迁移备份…';
    try{
      const payload=await buildLegacyBackup(offsets);
      const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;
      link.download=payload.map.fileName.replace(/\\.[^.]+$/,'')+'-桌面迁移备份.json';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      status.textContent='迁移备份已生成。';
    }catch(error){
      status.textContent='无法生成迁移备份：'+error.message;
    }
  };

`;

function upgradePage(html) {
  html = replaceExactly(html, '<span class="app-version" id="appVersion">版本 1.0.2</span>',
    '<span class="app-version" id="appVersion">版本 ' + version + '</span>');
  const auxEnd = '          <p id="exportOffsetStatus" role="status"></p>\n        </section>';
  html = replaceExactly(html, auxEnd, auxEnd + `
        <section aria-labelledby="legacyBackupTitle">
          <h3 id="legacyBackupTitle">桌面迁移</h3>
          <button type="button" id="exportLegacyBackupBtn">导出桌面迁移备份（.json）</button>
          <p id="legacyBackupStatus" role="status" aria-live="polite"></p>
        </section>`);
  html = replaceExactly(html, viewerFunction('buildShelfNodeCsv'), csvAdapter, 'CSV 生成');
  html = replaceExactly(html, viewerFunction('formatExportCoord'), '', '旧坐标格式化');
  html = replaceExactly(html, '  function showAlert(msg, type = ', backupHandler + '  function showAlert(msg, type = ');
  const legacyHeader = /^    if \(bytes\.length < 4[\s\S]*?^    Object\.assign\(state, \{ fileName, buffer: bytes,/m;
  const header = html.match(legacyHeader);
  assert.ok(header, '缺少旧版地图头适配');
  const previousHeader = header[0].slice(0, header[0].lastIndexOf('    Object.assign'));
  html = replaceExactly(html, legacyHeader, `    let raster;
    try {
      const parsed=trialShared.parseMap(bytes);
      raster={...trialShared.mapMetrics(parsed),floor:parsed.floor,payloadStart:parsed.baseOffsetBytes};
      showAlert('解析成功！已加载 '+raster.width+' × '+raster.height+' 栅格地图。','info');
    } catch {
      raster=legacyRasterHeader(bytes,arrayBuffer);
    }
    if(!raster)return;
    const {width,height,resX,resY,originX,originY,floor,payloadStart}=raster;
    Object.assign(state, { fileName, buffer: bytes,`, '地图头解析');
  const parserMarker = '  function parseFile(arrayBuffer, fileName) {';
  html = replaceExactly(html, parserMarker, '  function legacyRasterHeader(bytes,arrayBuffer){\n' +
    previousHeader.trimEnd() + '\n    return {width,height,resX,resY,originX,originY,floor,payloadStart};\n  }\n\n' + parserMarker);
  html = replaceExactly(html, /^    let hash=2166136261;\n    for\(const byte of bytes\)[^\n]+\n    mapKey=[^\n]+$/m,
    "    mapKey='shelf-review-v1/'+bytes.length+'/'+trialShared.fnv1a32(bytes);", '旧地图指纹');
  html = replaceExactly(html, viewerFunction('insetShelfCorners'), `  function insetShelfCorners(corners,pixels){
    return trialShared.insetShelfCorners(corners,pixels);
  }`, '四角内缩');
  html = replaceExactly(html, viewerFunction('loadAutoSparseShelves'), `  function loadAutoSparseShelves(grid,baseShelves){
    return trialShared.loadAutoSparseShelves(grid,baseShelves,state);
  }`, '稀疏候选检测');
  html = replaceExactly(html, viewerFunction('suppressUnrecordedSparseShelves'), `  function suppressUnrecordedSparseShelves(candidates,automatic,ids,data){
    return trialShared.suppressUnrecordedSparseShelves(candidates,automatic,ids,data,manualShelves);
  }`, '补检抑制');
  html = replaceExactly(html, viewerFunction('mergedCorners'), `  function mergedCorners(first,second){
    return trialShared.mergedCorners(first,second,state);
  }`, '书架合并');
  html = replaceExactly(html, viewerFunction('cropBounds'), '', '区域裁图范围');
  html = replaceExactly(html, /^    const bounds=cropBounds\(saved\.corners[^\n]+\n    if\(bounds\.width<=0[^\n]+$/m,
    `    let bounds;
    try {bounds=trialShared.cropBounds(saved.corners,state.width,state.height);}
    catch {regionControls.regionChangeStatus.textContent='裁图范围为空，请检查区域角点。';return;}`, '区域裁图范围适配');
  html = replaceExactly(html, /^      const manifest=\{\n        version:1,[\s\S]*?^      \};/m, `      const manifest=trialShared.buildRegionManifest({
        parse:{floor:state.floor,width:state.width,height:state.height,originM:[state.originX,state.originY],
          resolutionM:[state.resX,state.resY],deltaBytes:scannedOffset,
          effectiveOffsetBytes:Math.max(0,state.basePayloadStart+scannedOffset)},
        asset:{fileName:state.fileName,contentId:mapKey},
        region:{...saved,boundaryGrid:saved.corners,revision:saved.rev},
        shelfIds:numbering.byRegion.get(saved.id).shelfIds,range:regionRange(saved),pngFile:prefix+'.png',
      });`, '区域 JSON 生成');
  return html;
}

function upgradeCsvTest(source) {
  if (source.includes('// T14 共享 CSV')) return source;
  source = replaceExactly(source, '  constructor() { super(2026,10,29,0,15); }',
    '  constructor(...args) { if (args.length) super(...args); else super(2026,10,29,0,15); }');
  source = replaceExactly(source, "'shelfInfoText','rackLabel','angleDeg','shelfStatus','blockDraft','formatExportCoord',",
    "'shelfInfoText','rackLabel','angleDeg','shelfStatus','blockDraft',");
  source = replaceExactly(source, '    shelves, regions, state:{...state}, Date:ExportDate, Blob, csvBtn:{},',
    '    shelves, regions, state:{...state}, Date:ExportDate, Blob, TextEncoder, TextDecoder, csvBtn:{},');
  return source.trimEnd() + `

// T14 共享 CSV
test('旧页面调用共享序列化器，偏移前仍使用旧版三位世界坐标', () => {
  const small=shelf('S002',0.0098,2);
  const page=viewerHarness([small],[]);
  const offsets={x:0.00049,y:0};
  const raw=state.originX+small.corners[0][0]*state.resX;
  assert.equal(raw.toFixed(3),'10.250');
  const result=page.build(offsets);
  assert.equal(result.ok,true);
  assert.equal(parseCsv(result.csv)[0][4],'10.250');
  assert.equal((raw+offsets.x).toFixed(3),'10.251');
  assert.equal(new TextDecoder('utf-8',{ignoreBOM:true}).decode(result.bytes),'\\ufeff'+result.csv);
});
`;
}

function upgradeUiTest(source) {
  if (source.includes('// T14 桌面迁移备份')) return source;
  return source.trimEnd() + `

// T14 桌面迁移备份
test('桌面迁移入口位于辅助面板，页面只加载内联代码并显示新版', () => {
  const drawer=html.match(/<section\\b[^>]*\\bid="auxPanel"[^>]*>([^]*?)^    <\\/section>/m)?.[1];
  assert.match(drawer,/<button\\b[^>]*id="exportLegacyBackupBtn"[^>]*>导出桌面迁移备份（.json）<\\/button>/);
  assert.match(drawer,/<p\\b[^>]*id="legacyBackupStatus"[^>]*role="status"/);
  assert.match(html,/<span\\b[^>]*id="appVersion"[^>]*>版本 1\\.0\\.3<\\/span>/);
  assert.doesNotMatch(html,/<script\\b[^>]*\\b(?:src|type="module")[^>]*>/i);
});
`;
}

async function generate() {
  const originals = Object.fromEntries(await Promise.all(edited.map(async path => [path, await read(trial, path)])));
  const before = originals[htmlPath];
  const opening = [
    before.includes(generated), originals[csvTest].includes('// T14 共享 CSV'),
    originals[uiTest].includes('// T14 桌面迁移备份'),
  ];
  assert.ok(opening.every(flag => flag === opening[0]), '外部工作区是部分更新状态，请先恢复完整基线。');
  const adapted = opening[0] ? before : upgradePage(before);
  const inline = await sharedScript();
  const page = replaceExactly(adapted, adapted.match(plainScript)?.[0], inline, '共享脚本');
  const files = {
    [htmlPath]: page,
    [csvTest]: upgradeCsvTest(originals[csvTest]),
    [uiTest]: upgradeUiTest(originals[uiTest]),
  };
  new Script(files[csvTest], { filename: csvTest });
  new Script(files[uiTest], { filename: uiTest });
  for (const match of page.matchAll(new RegExp(plainScript.source, 'g'))) new Script(match[1], { filename: htmlPath });
  return { files, originals, updated: opening[0] };
}

async function copyFixtureLink(from, to) {
  try {
    await symlink(from, to);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function stagePath(path) {
  assert.ok(path, '请指定暂存目录。');
  const stage = resolve(path);
  assert.ok(stage.startsWith(resolve(desktop, 'data') + '/') || stage.startsWith('/private/tmp/') ||
    stage.startsWith('/tmp/'), '暂存目录须位于项目 data/ 或系统临时目录。');
  return stage;
}

async function stageFiles(stage) {
  const { files, originals } = await generate();
  await Promise.all(['tests', '书架试标'].map(path => mkdir(join(stage, path), { recursive: true })));
  const unedited = ['tests/shelf-layout.test.cjs', 'tests/shelf-outlines.test.cjs', 'tests/shelf-region.test.cjs'];
  await Promise.all(unedited.map(async name => writeFile(join(stage, name), await read(trial, name))));
  await Promise.all(['data', 'plan', 'tools', 'shelf-detection.js']
    .map(path => copyFixtureLink(join(trial, path), join(stage, path))));
  await Promise.all(edited.map(path => writeFile(join(stage, path), files[path])));
  const proof = Object.fromEntries(edited.map(path => [path, {
    before: digest(originals[path]), after: digest(files[path]),
  }]));
  await writeFile(join(stage, 'sync-proof.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify({ stage, files: proof }));
}

async function applyFiles(stage) {
  const { files, originals, updated } = await generate();
  const proof = JSON.parse(await read(stage, 'sync-proof.json'));
  const baseline = Object.fromEntries((await read(backup, 'SHA256SUMS')).trim().split('\n').map(line => {
    const separator = line.indexOf('  ');
    return [line.slice(separator + 2), line.slice(0, separator)];
  }));
  for (const path of edited) {
    assert.equal(digest(originals[path]), proof[path]?.before, '暂存后原文件已变化：' + path);
    if (!updated) assert.equal(digest(originals[path]), baseline[path], '原文件偏离 T01 基线：' + path);
    assert.equal(digest(files[path]), proof[path]?.after, '暂存场景与当前共享源码不一致：' + path);
    assert.equal(digest(await read(stage, path)), proof[path].after, '暂存文件已变化：' + path);
  }
  const tempFiles = [];
  const replaced = [];
  try {
    for (const path of edited) {
      const target = join(trial, path);
      const temp = target + '.t14-' + process.pid;
      const mode = (await stat(target)).mode & 0o777;
      await writeFile(temp, files[path], { flag: 'wx', mode });
      tempFiles.push({ path, target, temp, mode });
    }
    for (const { path, target, temp, mode } of tempFiles) {
      assert.equal(digest(await readFile(target)), proof[path].before, '写入前原文件已变化：' + path);
      await rename(temp, target);
      replaced.push({ path, target, mode });
    }
  } catch (error) {
    for (const { path, target, mode } of replaced.toReversed()) {
      assert.equal(digest(await readFile(target)), proof[path].after, '回退前目标又发生变化：' + path);
      await writeFile(target, originals[path], { mode });
    }
    throw error;
  } finally {
    await Promise.all(tempFiles.map(({ temp }) => rm(temp, { force: true })));
  }
  console.log(JSON.stringify({ version, files: proof }));
}

const [action, path, ...extra] = process.argv.slice(2);
assert.equal(extra.length, 0, '参数过多。');
if (action === '--stage') await stageFiles(stagePath(path));
else if (action === '--apply') await applyFiles(stagePath(path));
else if (action === '--check' && !path) {
  const { files, originals } = await generate();
  for (const name of edited) assert.equal(digest(files[name]), digest(originals[name]), '试标页待同步：' + name);
  console.log(JSON.stringify({ version, htmlSha256: digest(files[htmlPath]) }));
} else throw new Error('用法：sync-trial-html.mjs --stage <目录> | --apply <目录> | --check');
