import {
  dot2, edgeCross, HIT_QUAD_TOLERANCE, hitQuad, metres, minimumShelfTurn, offset2, polygonError,
  polygonsOverlap, positiveInteger, projectionOverlap, projectionRange, quadCenter,
  quadError, REGION_EPSILON, shelfFrame, shelfGeometry, toGrid, twiceArea,
} from './geometry.js';

const REGION_PADDING = .25;
export const DEFAULT_SECTION_WIDTH_M = .875;

export function estimateShelfColumns(lengthM) {
  return Math.max(1, Math.round(lengthM / DEFAULT_SECTION_WIDTH_M));
}

function convexHull(points){
  const sorted=points.slice().sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
  function chain(ordered){
    const line=[];
    for(const p of ordered){
      while(line.length>1 && edgeCross(line.at(-2),line.at(-1),p)<=1e-10)line.pop();
      line.push(p);
    }
    return line.slice(0,-1);
  }
  return [...chain(sorted),...chain(sorted.reverse())].reverse();
}
function clipRegionPolygon(points,axis,limit,sign){
  return points.flatMap((p,i)=>{
    const q=points[(i+1)%points.length];
    const a=sign*(p[axis]-limit),b=sign*(q[axis]-limit);
    const clipped=a>=0?[p]:[];
    if((a<0 && b>0) || (a>0 && b<0)){
      const crossing=p.map((value,j)=>j===axis?limit:value+(q[j]-value)*a/(a-b));
      clipped.push(crossing);
    }
    return clipped;
  });
}
function shelfRegionHull(shelves,map,padding=0){
  const gridByMetric=new Map(shelves.flatMap(f=>f.corners.map(p=>[metres(p,map),p])));
  const points=convexHull([...gridByMetric.keys()]);
  if(!padding)return points.map(p=>gridByMetric.get(p).slice());
  const radial=Array.from({length:8},(_,i)=>[Math.cos(i*Math.PI/4),Math.sin(i*Math.PI/4)]);
  let padded=convexHull(points.flatMap(p=>radial.map(v=>offset2(p,v,padding))));
  padded=clipRegionPolygon(padded,0,-.5*map.resX,1);
  padded=clipRegionPolygon(padded,1,-.5*map.resY,1);
  padded=clipRegionPolygon(padded,0,(map.width-.5)*map.resX,-1);
  padded=clipRegionPolygon(padded,1,(map.height-.5)*map.resY,-1);
  return convexHull(padded).map(p=>{
    const [x,y]=toGrid(p,map);
    return [Math.min(map.width-.5,Math.max(-.5,x)),Math.min(map.height-.5,Math.max(-.5,y))];
  });
}
export function computeRegionHull({ region, members, regions, shelves, map }) {
  const tight = members.length ? shelfRegionHull(members, map) : region.corners;
  const error = polygonError(tight, map);
  if (error) return { corners: null, error };
  const conflicts = corners => findRegionShelfConflicts([...regions, { ...region, corners }], shelves);
  const [conflict] = conflicts(tight);
  if (conflict) return { corners: null, error: regionShelfConflictMessage(conflict), conflict };
  if (!members.length) return { corners: tight, error: '' };
  const padded = shelfRegionHull(members, map, REGION_PADDING);
  return { corners: polygonError(padded, map) || conflicts(padded).length ? tight : padded, error: '' };
}

function naturalShelfNeighbours(a,b){
  const turn=minimumShelfTurn(b.angle-a.angle);
  if(Math.abs(Math.sin(turn))>.34)return false;
  const heading=a.angle+turn/2;
  const long=[Math.cos(heading),Math.sin(heading)],normal=[-long[1],long[0]];
  const longOverlap=projectionOverlap(projectionRange(a.points,long),projectionRange(b.points,long));
  const normalOverlap=projectionOverlap(projectionRange(a.points,normal),projectionRange(b.points,normal));
  const delta=[b.center[0]-a.center[0],b.center[1]-a.center[1]];
  const normalDistance=Math.abs(dot2(delta,normal));
  const sameColumn=-normalOverlap<=2+REGION_EPSILON &&
    longOverlap+REGION_EPSILON>=.5*Math.min(a.length,b.length) &&
    normalDistance+REGION_EPSILON>=.5*(a.depth+b.depth);
  const alongside=-longOverlap<=2.2+REGION_EPSILON && longOverlap<=.1+REGION_EPSILON &&
    normalDistance<=1.2+REGION_EPSILON;
  return sameColumn || alongside;
}
export function detectNaturalRegions(shelves,map){
  const items=shelves.map(shelf=>({...shelfFrame(shelf,map),shelf,neighbours:[]}));
  for(const [i,item] of items.entries()){
    for(let j=0;j<i;j++){
      const other=items[j];
      if(!naturalShelfNeighbours(item,other))continue;
      item.neighbours.push(other);other.neighbours.push(item);
    }
  }
  const visited=new Set(),groups=[];
  for(const item of items){
    if(visited.has(item))continue;
    const component=[item];
    visited.add(item);
    for(const member of component){
      for(const neighbour of member.neighbours){
        if(visited.has(neighbour))continue;
        visited.add(neighbour);component.push(neighbour);
      }
    }
    if(component.length>=3){
      const members=component.map(f=>f.shelf);
      groups.push({members,corners:shelfRegionHull(members,map)});
    }
  }
  // A merged hull may reach another pair already checked, so restart the search after each merge.
  for(let i=0;i<groups.length;i++){
    const group=groups[i];
    const j=groups.findIndex((peer,index)=>index>i && polygonsOverlap(group.corners,peer.corners));
    if(j<0)continue;
    group.members.push(...groups[j].members);
    group.corners=shelfRegionHull(group.members,map);
    groups.splice(j,1);
    i=-1;
  }
  const center=members=>members.reduce(([x,y],f)=>{
    const [cx,cy]=quadCenter(f.corners);
    return [x+cx/members.length,y+cy/members.length];
  },[0,0]);
  return groups.map(({members})=>({members,center:center(members)}))
    .sort((a,b)=>b.center[1]-a.center[1] || a.center[0]-b.center[0])
    .map(({members})=>members.map(f=>f.id).sort());
}

export function matchRegroupedRegions(previousRegions, groups) {
  const groupByShelf = new Map();
  for (const [groupIndex, shelfIds] of groups.entries()) {
    for (const shelfId of shelfIds) groupByShelf.set(shelfId, groupIndex);
  }
  const candidates = previousRegions.flatMap(({ shelfIds }, regionIndex) => {
    const sharedByGroup = new Map();
    for (const shelfId of shelfIds) {
      const groupIndex = groupByShelf.get(shelfId);
      if (groupIndex !== undefined) sharedByGroup.set(groupIndex, (sharedByGroup.get(groupIndex) ?? 0) + 1);
    }
    return Array.from(sharedByGroup, ([groupIndex, count]) => ({ regionIndex, groupIndex, count }));
  });
  candidates.sort((a, b) => b.count - a.count || a.regionIndex - b.regionIndex || a.groupIndex - b.groupIndex);

  const matchedRegions = new Map();
  const usedGroups = new Set();
  for (const { regionIndex, groupIndex } of candidates) {
    if (matchedRegions.has(regionIndex) || usedGroups.has(groupIndex)) continue;
    matchedRegions.set(regionIndex, groups[groupIndex]);
    usedGroups.add(groupIndex);
  }
  const matches = [];
  const removedRegions = [];
  for (const [regionIndex, region] of previousRegions.entries()) {
    if (matchedRegions.has(regionIndex)) matches.push({ region, shelfIds: matchedRegions.get(regionIndex) });
    else removedRegions.push(region);
  }
  return { matches, newGroups: groups.filter((_, index) => !usedGroups.has(index)), removedRegions };
}

export function orderRegionShelves(memberShelves, rule, map) {
  if (!memberShelves.length) return [];
  const byRow = rule.majorAxis === 'row';
  const primaryReversed = byRow ? rule.rowOrder === 'btt' : rule.columnOrder === 'rtl';
  const secondaryReversed = byRow ? rule.columnOrder === 'rtl' : rule.rowOrder === 'btt';
  const compareKeys = (a, b) =>
    (a.shelf.tieBreakKey ?? a.shelf.id).localeCompare(b.shelf.tieBreakKey ?? b.shelf.id);
  // Form groups in the same direction regardless of the requested traversal.
  // Columns are built from west to east and rows from north to south.
  const shelves = memberShelves.map(shelf => {
    const [x, y] = metres(quadCenter(shelf.corners), map);
    const [low, high] = projectionRange(shelf.corners, byRow ? [0, 1] : [1, 0]);
    return {
      shelf,
      primary: byRow ? -y : x,
      secondary: byRow ? x : -y,
      span: (high - low) * (byRow ? map.resY : map.resX),
    };
  }).sort((a, b) => a.primary - b.primary || a.secondary - b.secondary || compareKeys(a, b));
  const narrowest = shelves.reduce((min, item) => Math.min(min, item.span), Infinity);
  const bandwidth = Math.min(1.8, Math.max(.35, narrowest * .45));
  const groups = [];
  for (const item of shelves) {
    let group = groups.at(-1);
    if (!group || item.primary - group[0].primary > bandwidth) groups.push(group = []);
    group.push(item);
  }
  if (primaryReversed) groups.reverse();
  return groups.flatMap((group, index) => {
    const reverse = secondaryReversed !== Boolean(rule.snake && index % 2);
    const x = (byRow ? reverse : primaryReversed) ? -1 : 1;
    const y = (byRow ? primaryReversed : reverse) ? 1 : -1;
    return group.sort((a, b) => (reverse ? -1 : 1) * (a.secondary - b.secondary) ||
      a.primary - b.primary || compareKeys(a, b)).map(({ shelf }) => ({ shelf, direction: [x, y] }));
  });
}

function startIndex(corners,n,map){
  return n.start??(twiceArea(corners)*map.resX*map.resY<0?(n.edge+1)%4:n.edge);
}

export function orderedFaceStart(corners, edge, rule, map) {
  const end = (edge + 1) % 4;
  const [x1, y1] = metres(corners[edge], map);
  const [x2, y2] = metres(corners[end], map);
  const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
  const forward = horizontal
    ? (x1 <= x2) !== (rule?.columnOrder === 'rtl')
    : (y1 >= y2) !== (rule?.rowOrder === 'btt');
  return forward ? edge : end;
}

function regionalFaceEdge(corners, { axis, angle }, direction, map) {
  const dim = Math.abs(Math.sin(angle)) > Math.abs(Math.cos(angle)) ? 0 : 1;
  const resolution = dim === 0 ? map.resX : map.resY;
  const midpoint = edge => (corners[edge][dim] + corners[(edge + 1) % 4][dim]) / 2;
  return (midpoint(axis + 2) - midpoint(axis)) * resolution * direction[dim] >= 0 ? axis : axis + 2;
}

export function regionalShelfNaming(shelf, direction, map, rule) {
  const { corners, naming } = shelf;
  if (!direction && !naming && !positiveInteger(shelf.rackNumber)) return null;
  const geometry = shelfGeometry(corners, map.resX, map.resY, shelf.axis);
  const edge = direction ? regionalFaceEdge(corners, geometry, direction, map)
    : naming?.edge ?? geometry.axis;
  if (shelf.source?.namingCleared && !shelf.faceConfig) return { edge };
  const onLongEdge = naming?.edge % 2 === geometry.axis;
  const flipped = onLongEdge && naming.edge !== edge;
  const [a, b] = flipped ? [naming.b, naming.a] : [naming?.a, naming?.b];
  const startColumn = naming?.startColumn ?? 1;
  if (naming?.start !== undefined && naming.columnAligned !== true) {
    if (!onLongEdge) return { edge, a, b, startColumn };
    return { ...naming, edge, a, b, startColumn, start: (naming.start + (flipped ? 2 : 0)) % 4 };
  }
  const estimated = estimateShelfColumns(geometry.length);
  return {
    edge, a: a ?? estimated, b: b ?? estimated, startColumn,
    columnAligned: true, start: orderedFaceStart(corners, edge, rule, map),
  };
}
export function facePointIndices(corners,n,map){
  const start=startIndex(corners,n,map);
  const end=start===n.edge?(n.edge+1)%4:n.edge;
  if (n.columnAligned === true) return [start, end, (end + 2) % 4, (start + 2) % 4];
  return [start,end,(start+2)%4,(end+2)%4];
}
export function pointNames(corners,n,code,map){
  const names=['','','',''];
  if(!n || !code || !positiveInteger(n.a) || !positiveInteger(n.b))return names;
  const first = positiveInteger(n.startColumn) ? n.startColumn : 1;
  const aLast = first + (n.a - 1), bLast = first + (n.b - 1);
  if (!positiveInteger(aLast) || !positiveInteger(bLast)) return names;
  const [aStart,aEnd,bStart,bEnd]=facePointIndices(corners,n,map);
  names[aStart]=code+'A面'+first+'列S';
  names[aEnd]=code+'A面'+aLast+'列E';
  names[bStart]=code+'B面'+first+'列S';
  names[bEnd]=code+'B面'+bLast+'列E';
  return names;
}

export function regionPrefixError(prefix){
  return typeof prefix!=='string' || !prefix.trim() || /[,\r\n]/.test(prefix)?
    '区域前缀不能为空，也不能含英文逗号或换行。':'';
}
const numberingFailure = error => ({ ok: false, error });

/** Resolve dependencies in display order, then return sources before their dependants. */
export function resolveRegionContinuationGraph(regions) {
  const byId = new Map(regions.map(region => [region.id, region]));
  if (byId.size !== regions.length) return numberingFailure('区域标识重复。');
  const sourceByRegion = new Map(), explicitSources = new Set();
  let previousOccupied = null;
  for (const region of regions) {
    const { id, prefix, numberingMode, continueFromRegionId: explicit, shelfIds } = region;
    if (explicit != null) {
      if (numberingMode !== 'continue' || !byId.has(explicit) || explicit === id) {
        return numberingFailure(prefix + ' 的接续源区域无效。');
      }
      if (explicitSources.has(explicit)) {
        return numberingFailure(byId.get(explicit).prefix + ' 已被其他区域接续。');
      }
      explicitSources.add(explicit);
      sourceByRegion.set(id, explicit);
    } else if (numberingMode === 'continue' && shelfIds.length && previousOccupied !== null) {
      sourceByRegion.set(id, previousOccupied);
    }
    if (shelfIds.length) previousOccupied = id;
  }
  const orderedRegionIds = [], resolved = new Set();
  for (const { id } of regions) {
    const chain = new Set();
    for (let current = id; current !== undefined && !resolved.has(current); current = sourceByRegion.get(current)) {
      if (chain.has(current)) return numberingFailure('区域编号规则形成接续循环，请调整源区域或区域顺序。');
      chain.add(current);
    }
    for (const current of [...chain].reverse()) {
      resolved.add(current);
      orderedRegionIds.push(current);
    }
  }
  return { ok: true, error: '', sourceByRegion, orderedRegionIds };
}

function numberingMembers(regions, available) {
  const membersByRegion = new Map(), prefixes = new Set();
  for (const region of regions) {
    const { id, prefix, numberingMode, startRack, majorAxis = 'column', columnOrder, rowOrder, snake } = region;
    const prefixError = regionPrefixError(prefix);
    if (prefixError) return numberingFailure(prefixError);
    if (prefixes.has(prefix)) return numberingFailure('区域前缀 ' + prefix + ' 已被使用。');
    prefixes.add(prefix);
    if (!Array.isArray(region.shelfIds) || !['independent', 'continue'].includes(numberingMode) ||
        !positiveInteger(startRack) || !['column', 'row'].includes(majorAxis) ||
        !['ltr', 'rtl'].includes(columnOrder) || !['ttb', 'btt'].includes(rowOrder) ||
        typeof snake !== 'boolean') return numberingFailure(prefix + ' 的编号规则无效。');
    const members = [];
    for (const shelfId of region.shelfIds) {
      const shelf = available.get(shelfId);
      if (!shelf) return numberingFailure(prefix + ' 的书架 ' + shelfId + ' 已不存在或重复归区。');
      members.push(shelf);
      available.delete(shelfId);
    }
    membersByRegion.set(id, members);
  }
  return { ok: true, membersByRegion };
}

function effectiveRegionNumbering(region, source, count) {
  const { continueFromRegionId = null, numberingMode, prefix, startRack } = region;
  const effectivePrefix = continueFromRegionId === null ? prefix : source.effectivePrefix;
  const startingAt = numberingMode === 'continue' && count ? 1 : startRack;
  const effectiveStartRack = !source ? startingAt
    : source.endRack === null ? source.effectiveStartRack : source.endRack + 1;
  return {
    effectivePrefix, effectiveStartRack, continueFromRegionId,
  };
}

function assignRegionRacks(ordered, range, region, byShelf) {
  const reservedRacks = new Set(ordered.map(({ shelf }) => shelf.rackNumber).filter(positiveInteger));
  let nextAutoRack = range.effectiveStartRack;
  let startRack = null, endRack = null;
  for (const { shelf, direction } of ordered) {
    const rackLocked = positiveInteger(shelf.rackNumber);
    if (!rackLocked) while (reservedRacks.has(nextAutoRack)) nextAutoRack += 1;
    const rack = rackLocked ? shelf.rackNumber : nextAutoRack++;
    if (!positiveInteger(rack)) return null;
    startRack = startRack === null ? rack : Math.min(startRack, rack);
    endRack = endRack === null ? rack : Math.max(endRack, rack);
    byShelf.set(shelf.id, {
      regionId: region.id, rack, rackLocked, rackCode: range.effectivePrefix + rack + '架', direction,
      rule: region,
    });
  }
  return { ...range, startRack, endRack, shelfIds: ordered.map(({ shelf }) => shelf.id) };
}

export function computeRegionalNumbering(regions, shelves, map) {
  const available = new Map(shelves.map(shelf => [shelf.id, shelf]));
  const membership = numberingMembers(regions, available);
  if (!membership.ok) return membership;
  const graph = resolveRegionContinuationGraph(regions);
  if (!graph.ok) return graph;
  const regionsById = new Map(regions.map(region => [region.id, region]));
  const byRegion = new Map(regions.map(({ id }) => [id, null])), byShelf = new Map();
  for (const id of graph.orderedRegionIds) {
    const region = regionsById.get(id);
    const members = membership.membersByRegion.get(id);
    const source = byRegion.get(graph.sourceByRegion.get(id));
    const range = effectiveRegionNumbering(region, source, members.length);
    const ordered = orderRegionShelves(members, region, map);
    const assigned = positiveInteger(range.effectiveStartRack) && assignRegionRacks(ordered, range, region, byShelf);
    if (!assigned) return numberingFailure(region.prefix + ' 的架号超出安全整数范围。');
    byRegion.set(id, assigned);
  }
  return { ok: true, error: '', byRegion, byShelf, unassignedIds: [...available.keys()] };
}

function defaultRegion({id,rev=1,corners=[],shelfIds=[]}){
  return {id,rev,status:'待 Codex 标注',prefix:'',prefixCustom:false,
    numberingMode:'independent',startRack:1,columnOrder:'ltr',rowOrder:'ttb',snake:false,
    corners,shelfIds};
}
function refreshRegionPrefixes(regions){
  regions.forEach((region,i)=>{if(!region.prefixCustom)region.prefix=(i+1)+'区';});
}
function regionNumber(id){
  return typeof id==='string' && /^R[0-9]{3,}$/.test(id)?Number(id.slice(1)):0;
}
function polygonBounds(points) {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  return { left, right, bottom, top };
}

function regionBounds(points) {
  const bounds = polygonBounds(points);
  const spanX = bounds.right - bounds.left;
  const spanY = bounds.top - bounds.bottom;
  const tolerance = HIT_QUAD_TOLERANCE + 16 * Number.EPSILON * spanX * spanY;
  let paddingX = tolerance, paddingY = tolerance;
  for (const [i, point] of points.entries()) {
    const before = points[(i + points.length - 1) % points.length];
    const after = points[(i + 1) % points.length];
    const scale = tolerance / Math.abs(edgeCross(before, point, after));
    // At each extremum, either adjacent edge can admit points just outside the box.
    // Divide the edge-cross tolerance by their turn to cover even very acute vertices.
    if (!Number.isFinite(scale)) return { left: -Infinity, right: Infinity, bottom: -Infinity, top: Infinity };
    paddingX = Math.max(paddingX, scale * (Math.abs(point[1] - before[1]) + Math.abs(after[1] - point[1])));
    paddingY = Math.max(paddingY, scale * (Math.abs(point[0] - before[0]) + Math.abs(after[0] - point[0])));
  }
  return {
    left: bounds.left - paddingX, right: bounds.right + paddingX,
    bottom: bounds.bottom - paddingY, top: bounds.top + paddingY,
  };
}

function shelfBounds(shelves) {
  const checked = [];
  for (const shelf of shelves) {
    const points = shelf.corners ?? shelf.cornersGrid;
    if (points?.length !== 4 || (shelf.lifecycle && shelf.lifecycle !== 'active')) continue;
    checked.push({ shelf, points, ...polygonBounds(points) });
  }
  return checked;
}

function shelvesInside(region, shelves) {
  const points = region.corners ?? region.boundaryGrid;
  if (!(points?.length >= 3)) return [];
  const bounds = regionBounds(points);
  return shelves.filter(({ left, right, bottom, top, points: corners }) =>
    left >= bounds.left && right <= bounds.right && bottom >= bounds.bottom && top <= bounds.top &&
    corners.every(point => hitQuad(point, points))).map(({ shelf }) => shelf);
}

function regionsByShelf(regions, shelves) {
  const matches = new Map();
  for (const region of regions) {
    for (const shelf of shelvesInside(region, shelves)) {
      const containing = matches.get(shelf);
      if (containing) containing.push(region);
      else matches.set(shelf, [region]);
    }
  }
  return matches;
}

function conflictsOf(matches) {
  return [...matches].flatMap(([shelf, regions]) => regions.length > 1 ? [{ shelf, regions }] : []);
}

export function findRegionShelfConflicts(regions, shelves) {
  return regions.length > 1 ? conflictsOf(regionsByShelf(regions, shelfBounds(shelves))) : [];
}

export function regionShelfConflictMessage({ shelf, regions }) {
  const codes = regions.map(region => region.displayCode ?? region.id).join('、');
  return `书架 ${shelf.displayCode ?? shelf.id} 被区域 ${codes} 同时完整包含，请调整区域边界。`;
}
function cloneRegion(region){
  return {...region,shelfIds:region.shelfIds.slice(),corners:region.corners.map(p=>p.slice())};
}
function equalRegionCorners(a,b){
  return a.length===b.length && a.every((p,i)=>p.every((v,j)=>Math.abs(v-b[i][j])<=REGION_EPSILON));
}
function rebuildRegionBoundaries(regions,shelves,map){
  const byId=new Map(shelves.map(f=>[f.id,f]));
  const previous=regions.map(region=>region.corners);
  const members=regions.map(region=>region.shelfIds.map(id=>byId.get(id)));
  for(const [i,region] of regions.entries()){
    if(members[i].length)region.corners=shelfRegionHull(members[i],map);
    const error=polygonError(region.corners,map);
    if(error)return region.prefix+'：'+error;
  }
  const checkedShelves = shelfBounds(shelves);
  const matches = regionsByShelf(regions, checkedShelves);
  const [conflict] = conflictsOf(matches);
  if (conflict) return regionShelfConflictMessage(conflict);
  // Compare each candidate against the tight and already accepted padded boundaries.
  for(const [i,region] of regions.entries()){
    if(members[i].length){
      const padded=shelfRegionHull(members[i],map,REGION_PADDING);
      if (!polygonError(padded, map)) {
        const contained = shelvesInside({ corners: padded }, checkedShelves);
        if (contained.every(shelf => !matches.has(shelf) || matches.get(shelf)[0] === region)) {
          for (const [shelf, [owner]] of matches) if (owner === region) matches.delete(shelf);
          for (const shelf of contained) matches.set(shelf, [region]);
          region.corners = padded;
        }
      }
    }
    if(previous[i].length && !equalRegionCorners(previous[i],region.corners)){
      if(!positiveInteger(region.rev+1))return region.prefix+' 的区域修订号超出安全整数范围。';
      region.rev++;
    }
  }
  return '';
}
export function planRegionMutation({regions,shelves,map,maxRegionNumber=0,action}){
  let next=regions.map(cloneRegion);
  let rebuild=false;
  for(const {id} of regions){
    const number=regionNumber(id);
    if(positiveInteger(number))maxRegionNumber=Math.max(maxRegionNumber,number);
  }
  const fail=error=>({ok:false,error});
  const selectedIds=new Set(action.shelfIds);
  const shelfIds=new Set(shelves.map(f=>f.id));
  const selectedRegion=next.find(r=>r.id===action.id);
  function addRegion(ids,corners){
    if(!positiveInteger(maxRegionNumber+1))return false;
    const id='R'+String(++maxRegionNumber).padStart(3,'0');
    next.push(defaultRegion({id,shelfIds:ids,corners}));
    return true;
  }
  function dropEmptyRegions(){
    const previouslyOccupied=new Set(regions.filter(r=>r.shelfIds.length).map(r=>r.id));
    next=next.filter(r=>r.shelfIds.length || !previouslyOccupied.has(r.id));
  }
  switch(action.type){
    case 'auto':
      next=[];
      for(const ids of detectNaturalRegions(shelves,map)){
        if(!addRegion(ids,[]))return fail('区域标识超出安全整数范围。');
      }
      rebuild=true;
      break;
    case 'create':
    case 'move': {
      const creating=action.type==='create';
      const target=next.find(r=>r.id===action.targetId);
      if(!creating && action.targetId!==null && !target)return fail('请选择有效的目标区域。');
      if(!selectedIds.size && (!creating || polygonError(action.corners,map)))
        return fail('请选择书架或在地图内框选一个区域。');
      for(const id of selectedIds)if(!shelfIds.has(id))return fail('书架 '+id+' 已不存在。');
      for(const region of next)region.shelfIds=region.shelfIds.filter(id=>!selectedIds.has(id));
      if(creating){
        const corners=selectedIds.size?[]:action.corners.map(p=>p.slice());
        if(twiceArea(corners)>0)corners.reverse();
        if(!addRegion([...selectedIds],corners))return fail('区域标识超出安全整数范围。');
      }else if(target)target.shelfIds.push(...selectedIds);
      dropEmptyRegions();
      rebuild=true;
      break;
    }
    case 'delete':
      if(!selectedRegion)return fail('请选择区域。');
      next=next.filter(r=>r!==selectedRegion);
      rebuild=true;
      break;
    case 'reorder': {
      const from=next.indexOf(selectedRegion),to=from+action.delta;
      if(from<0 || ![-1,1].includes(action.delta) || to<0 || to>=next.length)
        return fail('区域已在当前顺序的边界。');
      [next[from],next[to]]=[next[to],next[from]];
      break;
    }
    case 'rule': {
      if(!selectedRegion)return fail('请选择区域。');
      const patch=action.rule;
      for(const key of ['prefix','prefixCustom','numberingMode','startRack','majorAxis','columnOrder','rowOrder','snake','continueFromRegionId']){
        if(Object.hasOwn(patch,key))selectedRegion[key]=patch[key];
      }
      if(selectedRegion.numberingMode==='independent' && selectedRegion.continueFromRegionId!=null)
        selectedRegion.continueFromRegionId=null;
      if(Object.hasOwn(patch,'prefix')){
        const error=regionPrefixError(patch.prefix);
        if(error)return fail(error);
        selectedRegion.prefix=patch.prefix.trim();
        if(!Object.hasOwn(patch,'prefixCustom'))selectedRegion.prefixCustom=true;
      }
      break;
    }
    case 'geometry':
      for(const region of next)region.shelfIds=region.shelfIds.filter(id=>shelfIds.has(id));
      for(const [id,regionId] of Object.entries(action.memberships??{})){
        const region=next.find(r=>r.id===regionId);
        if(!region || !shelfIds.has(id))return fail('书架 '+id+' 的区域无法恢复。');
        if(!region.shelfIds.includes(id))region.shelfIds.push(id);
      }
      dropEmptyRegions();
      rebuild=true;
      break;
    case 'replace': {
      if(!Array.isArray(action.regions))return fail('区域记录无效。');
      const byId=new Map(shelves.map(f=>[f.id,f]));
      for(const region of action.regions){
        const number=regionNumber(region?.id);
        if(!positiveInteger(number) || !positiveInteger(region.rev) || region.status!=='待 Codex 标注' ||
           typeof region.prefixCustom!=='boolean' || !Array.isArray(region.shelfIds) ||
           region.shelfIds.some(id=>typeof id!=='string' || !id.trim()) || regionPrefixError(region.prefix))
          return fail('区域记录无效。');
        const error=polygonError(region.corners,map);
        if(error)return fail(region.prefix+'：'+error);
        if(twiceArea(region.corners)>0)return fail(region.prefix+' 的区域角点须按顺时针排列。');
        if(region.shelfIds.some(id=>!byId.get(id)?.corners.every(p=>hitQuad(p,region.corners))))
          return fail(region.prefix+' 的现有边界无法包含成员书架。');
        maxRegionNumber=Math.max(maxRegionNumber,number);
      }
      next=action.regions.map(cloneRegion);
      break;
    }
    default:
      return fail('不支持此区域操作。');
  }
  refreshRegionPrefixes(next);
  const numbering=computeRegionalNumbering(next,shelves,map);
  if(!numbering.ok)return fail(numbering.error);
  if (rebuild) {
    const error = rebuildRegionBoundaries(next, shelves, map);
    if (error) return fail(error);
  } else {
    const [conflict] = findRegionShelfConflicts(next, shelves);
    if (conflict) return fail(regionShelfConflictMessage(conflict));
  }
  return {ok:true,error:'',regions:next,maxRegionNumber,numbering};
}

export function migrateLegacyRegions(legacyRegions,shelves,map,maxRegionNumber=0){
  if(!legacyRegions.length){
    const result=planRegionMutation({regions:[],shelves,map,maxRegionNumber,action:{type:'auto'}});
    return {regions:result.regions??[],maxRegionNumber:result.maxRegionNumber??maxRegionNumber,
      skippedIds:[],invalidIds:[],conflicts:[],error:result.error};
  }
  const regions=[],skippedIds=[],invalidIds=[],conflicts=[],seen=new Set(),claimed=new Set();
  for(const legacy of legacyRegions){
    const id=legacy?.id;
    const number=regionNumber(id);
    if(!positiveInteger(number) || seen.has(id) || !positiveInteger(legacy.rev) ||
       legacy.status!=='待 Codex 标注' || !Array.isArray(legacy.corners) ||
       quadError(legacy.corners,-1,map)){
      invalidIds.push(id);
      continue;
    }
    maxRegionNumber=Math.max(maxRegionNumber,number);
    seen.add(id);
    const members=shelves.filter(f=>!claimed.has(f.id) && hitQuad(quadCenter(f.corners),legacy.corners));
    const shelfIds=members.map(f=>f.id);
    const region = defaultRegion({ id, corners: legacy.corners.map(point => point.slice()), shelfIds });
    const { corners, error, conflict } = computeRegionHull({ region, members, regions, shelves, map });
    if (conflict) {
      skippedIds.push(id);
      conflicts.push(conflict);
      continue;
    }
    if (error) {
      invalidIds.push(id);
      continue;
    }
    shelfIds.forEach(shelfId=>claimed.add(shelfId));
    const rev=equalRegionCorners(legacy.corners,corners) || !positiveInteger(legacy.rev+1)?legacy.rev:legacy.rev+1;
    regions.push({ ...region, rev, corners });
  }
  refreshRegionPrefixes(regions);
  return {regions,maxRegionNumber,skippedIds,invalidIds,conflicts,error:''};
}
