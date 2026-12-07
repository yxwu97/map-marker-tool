import {
  dot2, hitQuad, metres, mid2, minimumShelfTurn, offset2, quadCenter,
  quadError, shelfFrame, shelfGeometry, toGrid, twiceArea,
} from './geometry.js';

export function shelvesInBox(shelves,boxCorners){
  const isPoint=point=>Array.isArray(point) && point.length===2 && point.every(Number.isFinite);
  if(boxCorners.length<2 || !boxCorners.every(isPoint))return [];
  const xs=boxCorners.map(([x])=>x),ys=boxCorners.map(([,y])=>y);
  const left=Math.min(...xs),right=Math.max(...xs);
  const top=Math.min(...ys),bottom=Math.max(...ys);
  if(left===right || top===bottom)return [];
  return shelves.filter(shelf=>{
    if(!shelf || typeof shelf.id!=='string' || !shelf.id || !Array.isArray(shelf.corners) ||
      shelf.corners.length!==4 || !shelf.corners.every(isPoint) || !twiceArea(shelf.corners))return false;
    const [x,y]=quadCenter(shelf.corners);
    return x>=left && x<=right && y>=top && y<=bottom;
  }).map(shelf=>shelf.id);
}

export function moveShelfCenter(corners,center){
  const [x,y]=quadCenter(corners);
  return corners.map(([u,v])=>[u+(center[0]-x),v+(center[1]-y)]);
}
export function drawShelfRectangle(p1,p2,side,map){
  const a=metres(p1,map), b=metres(p2,map), s=metres(side,map);
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  if(!(length>0))return {error:'长边两端须为不同点。',corners:null};
  // Grid winding is clockwise even when an STCM metric axis is inverted.
  const sign=Math.sign(map.resX*map.resY), normal=[sign*dy/length,-sign*dx/length];
  const depth=(s[0]-a[0])*normal[0]+(s[1]-a[1])*normal[1];
  if(!(depth>0))return {error:'第三点须在长边一从起端到末端的顺时针一侧，请点另一侧或反向重画长边。',corners:null};
  if(depth>length+1e-9)return {error:'进深超过首条长边，请沿整排长边重新取点。',corners:null};
  const corners=[p1.slice(),p2.slice(),toGrid(offset2(b,normal,depth),map),toGrid(offset2(a,normal,depth),map)];
  return {corners,error:quadError(corners,-1,map)};
}

export function copyShelfRectangle(base, center, map) {
  const corners = moveShelfCenter(base.corners, center);
  const axis = base.axis ?? shelfGeometry(corners, map.resX, map.resY).axis;
  // Copies begin at the confirmed long edge and use the new-shelf winding.
  const offsets = twiceArea(corners) < 0 ? [0, 1, 2, 3] : [1, 0, 3, 2];
  const ordered = offsets.map(offset => corners[(axis + offset) % 4]);
  const error = quadError(ordered, -1, map);
  return { corners: error ? null : ordered, error };
}

export function mergedCorners(first, second, map) {
  const points = [...first.corners, ...second.corners];
  const [p, q] = first.corners.map(point => metres(point, map));
  const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
  const winding = Math.sign(twiceArea(first.corners));
  // Try the first shelf's orientation and fall back to the nearest grid axis.
  for (const heading of [angle, Math.round(angle / (Math.PI / 2)) * Math.PI / 2]) {
    const c = Math.cos(heading);
    const s = Math.sin(heading);
    const projected = points.map(point => {
      const [x, y] = metres(point, map);
      return [x * c + y * s, -x * s + y * c];
    });
    const along = projected.map(([u]) => u);
    const across = projected.map(([, v]) => v);
    const left = Math.min(...along);
    const right = Math.max(...along);
    const low = Math.min(...across);
    const high = Math.max(...across);
    const [near, far] = winding < 0 ? [high, low] : [low, high];
    const corners = [[left, near], [right, near], [right, far], [left, far]]
      .map(([u, v]) => toGrid([u * c - v * s, u * s + v * c], map));
    // Snap tiny round-off errors at exact cell boundaries.
    for (const point of corners) {
      for (const [axis, size] of [map.width, map.height].entries()) {
        if (Math.abs(point[axis] + .5) < 1e-8) point[axis] = -.5;
        if (Math.abs(point[axis] - (size - .5)) < 1e-8) point[axis] = size - .5;
      }
    }
    if (!quadError(corners, winding, map)) return corners;
  }
  return null;
}
function quadsIntersect(first,second){
  // A separating axis must be normal to an edge of one of the convex polygons.
  for(const points of [first,second])for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length], norm=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const axis=[(a[1]-b[1])/norm,(b[0]-a[0])/norm];
    const left=first.map(p=>dot2(p,axis)), right=second.map(p=>dot2(p,axis));
    if(Math.max(...left)<Math.min(...right)-1e-9 || Math.max(...right)<Math.min(...left)-1e-9)return false;
  }
  return true;
}

function rectangularBase(frame,length,depth,anchor){
  const {points,center,axis,u,v}=frame;
  const first=anchor==='p1'?points[axis]:offset2(offset2(center,u,-length/2),v,-depth/2);
  const second=offset2(first,u,length);
  const ordered=[first,second,offset2(second,v,depth),offset2(first,v,depth)];
  return points.map((_,i)=>ordered[(i-axis+4)%4]);
}
function adjustPeer(frame,reference,options,length,depth){
  const {points,axis,center,v}=frame;
  const turn=options.sameDirection?minimumShelfTurn(reference.angle-frame.angle):0;
  const c=Math.cos(turn),s=Math.sin(turn),result=[];
  // Resize along each labelled face about its midpoint, then change perpendicular
  // distance between the faces. This retains trapezoidal ends and A/B indices.
  for(let side=0;side<2;side++){
    const i=axis+side*2,j=(i+1)%4,mid=mid2(points[i],points[j]);
    const shift=options.sameDepth?(side-.5)*(depth-frame.depth):0;
    const ratio=options.sameLength?length/frame.length:1;
    for(const k of [i,j]){
      const x=mid[0]+(points[k][0]-mid[0])*ratio+v[0]*shift-center[0];
      const y=mid[1]+(points[k][1]-mid[1])*ratio+v[1]*shift-center[1];
      result[k]=[center[0]+c*x-s*y,center[1]+s*x+c*y];
    }
  }
  return result;
}
function endProjection(points,axis,u,align){
  if(align==='center')return dot2(quadCenter(points),u);
  const a=dot2(mid2(points[axis],points[(axis+3)%4]),u);
  const b=dot2(mid2(points[axis+1],points[(axis+2)%4]),u);
  return align==='start'?Math.min(a,b):Math.max(a,b);
}
export function quickLayoutOptions(action,current){
  const options={sameDirection:false,sameLength:false,sameDepth:false,align:'none',spacing:'keep',...current};
  switch(action){
    case 'start':
    case 'center':
    case 'end':
      options.align=action;
      break;
    case 'sameDirection':
    case 'sameLength':
    case 'sameDepth':
      options[action]=true;
      break;
    case 'spacing':
      options.spacing='equal';
      break;
  }
  return options;
}
export function layoutShelves({selected,unselected=[],baseId,map,region=null,options={}}){
  const errors=[],warnings=[];
  const result={ok:false,rows:[],errors,warnings,direction:null};
  const fail=(ids,message)=>errors.push({ids,message});
  const base=selected.find(f=>f.id===baseId);
  if(!base){fail([],'请选择基准架。');return result;}
  for(const f of selected){
    const shape=Array.isArray(f.corners) && f.corners.length===4 && f.corners.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite));
    const error=shape?quadError(f.corners,Math.sign(twiceArea(f.corners)),map):'四角坐标无效。';
    if(error)fail([f.id],error);
  }
  if(errors.length)return result;
  const ref=shelfFrame(base,map),length=options.length??ref.length,depth=options.depth??ref.depth;
  if(!Number.isFinite(length) || !Number.isFinite(depth) || depth<=0 || length+1e-9<depth){
    fail([baseId],'长、深须为正米数，且进深不能超过长度。');return result;
  }
  const refPoints=rectangularBase(ref,length,depth,options.anchor);
  const u=ref.u.slice();
  if(base.naming){
    const edge=base.naming.edge, start=base.naming.start??(twiceArea(ref.points)<0?(edge+1)%4:edge);
    if(dot2(refPoints[start],u)>dot2(refPoints[start===edge?(edge+1)%4:edge],u)){u[0]*=-1;u[1]*=-1;}
  }
  const sign=options.reverse?-1:1, normal=[-sign*u[1],sign*u[0]];
  result.direction=normal;
  const align=options.align??'none',spacing=options.spacing??'keep';
  const target=endProjection(refPoints,ref.axis,u,align);
  const items=selected.map(f=>{
    const frame=shelfFrame(f,map);
    let points=f===base?refPoints:adjustPeer(frame,ref,options,length,depth);
    if(align!=='none' && f!==base){
      const delta=target-endProjection(points,frame.axis,u,align);
      points=points.map(p=>offset2(p,u,delta));
    }
    const center=dot2(quadCenter(points),normal),bounds=points.map(p=>dot2(p,normal));
    return {id:f.id,points,frame,center,low:Math.min(...bounds)-center,high:Math.max(...bounds)-center};
  }).sort((a,b)=>a.center-b.center);
  if(spacing!=='keep' && !options.sameDirection){
    for(let i=1;i<items.length;i++)for(let j=0;j<i;j++){
      const turn=minimumShelfTurn(items[i].frame.angle-items[j].frame.angle);
      if(Math.abs(turn)>Math.PI/1800+1e-12)
        fail([items[i].id,items[j].id],'方向差超过 0.1°，请勾选「同向」。');
    }
  }
  for(let i=1;i<items.length;i++){
    if(items[i].center-items[i-1].center<.05-1e-10)
      fail([items[i-1].id,items[i].id],'排向中心差小于 0.05 米，请先移动或移出其中一架。');
  }
  // Signed supports also give the physical clearance of skewed quadrilaterals.
  const last=items.length-1;
  let gap=null;
  if(spacing==='specified'){
    gap=options.gap;
    if(!Number.isFinite(gap) || gap<=0){fail(items.map(f=>f.id),'指定净距须大于 0 米。');gap=null;}
  }else if(spacing==='equal' && last>=2){
    let available=items[last].center-items[0].center;
    for(let i=1;i<=last;i++)available-=items[i-1].high-items[i].low;
    gap=available/last;
    if(gap<=1e-10)fail(items.map(f=>f.id),'固定首末排之间没有足够空间形成正净距。');
  }
  const rows=result.rows;
  let previousHigh=null;
  for(let i=0;i<items.length;i++){
    const item=items[i];
    const move=i>0 && gap!==null && !(spacing==='equal' && i===last);
    const center=move?previousHigh+gap-item.low:item.center;
    const clearance=i?center+item.low-previousHigh:null;
    if(i && clearance<=1e-10)fail([items[i-1].id,item.id],'相邻排净距必须大于 0 米。');
    previousHigh=center+item.high;
    const points=item.points.map(p=>offset2(p,normal,center-item.center));
    const corners=points.map(p=>toGrid(p,map));
    const error=quadError(corners,Math.sign(twiceArea(item.frame.points)*map.resX*map.resY),map);
    if(error)fail([item.id],error);
    if(region && !corners.every(p=>hitQuad(p,region)))fail([item.id],'书架越过限定区域。');
    const g=shelfGeometry(corners,map.resX,map.resY,item.frame.axis);
    if(g.axis!==item.frame.axis)fail([item.id],'调整后原有长边变为短边，请修正尺寸。');
    const old=item.frame.center, next=quadCenter(points);
    rows.push({id:item.id,corners,...g,gap:clearance,displacement:Math.hypot(next[0]-old[0],next[1]-old[1])});
  }
  for(let i=0;i<rows.length;i++){
    const a=rows[i];
    for(let j=0;j<i;j++)if(quadsIntersect(a.corners,rows[j].corners))
      fail([a.id,rows[j].id],'所选书架相交。');
    for(const f of unselected)if(quadsIntersect(a.corners,f.corners))
      warnings.push({ids:[a.id,f.id],message:'与未选书架相交，请对图核实。'});
  }
  result.ok=!errors.length;
  return result;
}
