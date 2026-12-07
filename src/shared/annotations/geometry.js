// Grid-cell centre coordinates with metric sizing and tolerances.

export function shelfGeometry(points,rx,ry,previousAxis=0){
  const edges=points.map(([x,y],i)=>[(points[(i+1)%4][0]-x)*rx,(points[(i+1)%4][1]-y)*ry]);
  const lengths=edges.map(v=>Math.hypot(...v));
  const means=[(lengths[0]+lengths[2])/2,(lengths[1]+lengths[3])/2];
  const axis=Math.abs(means[0]-means[1])<=1e-12*Math.max(...means)?previousAxis:Number(means[1]>means[0]);
  const [ax,ay]=edges[axis].map(n=>n/lengths[axis]);
  const [bx,by]=edges[axis+2].map(n=>n/lengths[axis+2]);
  const sign=ax*bx+ay*by<0?-1:1;
  let angle=Math.atan2(ay+sign*by,ax+sign*bx);
  if(angle>Math.PI/2)angle-=Math.PI;
  if(angle<=-Math.PI/2)angle+=Math.PI;
  const d=edges[(axis+1)%4], e=edges[(axis+3)%4];
  const depth=Math.abs(-(d[0]-e[0])*Math.sin(angle)+(d[1]-e[1])*Math.cos(angle))/2;
  return {cx:points.reduce((sum,p)=>sum+p[0]/4,0),cy:points.reduce((sum,p)=>sum+p[1]/4,0),
    length:means[axis],depth,angle,axis};
}

export function inMap([x,y],map){
  const epsilon=1e-8;
  return x>=-.5-epsilon && y>=-.5-epsilon && x<=map.width-.5+epsilon && y<=map.height-.5+epsilon;
}
export function twiceArea(corners){
  return corners.reduce((sum,[x,y],i)=>{
    const [u,v]=corners[(i+1)%corners.length];return sum+x*v-y*u;
  },0);
}
export function quadError(points, winding, map){
  if(points.length!==4 || !points.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite) && inMap(p,map)))return '角点必须在地图内。';
  const edges=points.map(([x,y],i)=>[points[(i+1)%4][0]-x,points[(i+1)%4][1]-y]);
  if(edges.some(([x,y])=>Math.hypot(x,y)<1))return '每条边至少需要 1 个栅格单位。';
  const area=twiceArea(points);
  if(Math.abs(area)<2)return '选区面积至少需要 1 平方栅格。';
  if(edges.some(([x,y],i)=>{
    const [u,v]=edges[(i+1)%4];return winding*(x*v-y*u)<=1e-8;
  }))return '四角须按原顺序构成严格凸四边形。';
  return '';
}
export const HIT_QUAD_TOLERANCE = 1e-8;

export function hitQuad([x,y],points){
  if(points.length<3)return false;
  const cross=points.map(([px,py],i)=>{
    const [qx,qy]=points[(i+1)%points.length];return (qx-px)*(y-py)-(qy-py)*(x-px);
  });
  return cross.every(v=>v>=-HIT_QUAD_TOLERANCE) || cross.every(v=>v<=HIT_QUAD_TOLERANCE);
}

// Shelf edits use grid coordinates at the boundary and metres for all geometry.
export function dot2(a,b){return a[0]*b[0]+a[1]*b[1];}
export function offset2(p,v,d){return [p[0]+v[0]*d,p[1]+v[1]*d];}
export function mid2(a,b){return [(a[0]+b[0])/2,(a[1]+b[1])/2];}
export function quadCenter(points){return mid2(mid2(points[0],points[2]),mid2(points[1],points[3]));}

// Region rules use grid +Y as map north, independently of the canvas view.
export const REGION_EPSILON=1e-7;

export function positiveInteger(value){return Number.isSafeInteger(value) && value>0;}
export function edgeCross(a,b,p){
  return (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
}
export function polygonError(points,map){
  if(!Array.isArray(points) || points.length<3 ||
     !Array.from(points).every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite) && inMap(p,map)))
    return '区域至少需要三个地图内的有效角点。';
  const winding=Math.sign(twiceArea(points));
  if(!winding)return '区域面积必须大于零。';
  for(const [i,a] of points.entries()){
    const next=(i+1)%points.length,b=points[next];
    if(points.some((p,j)=>i!==j && next!==j && winding*edgeCross(a,b,p)<=1e-8))
      return '区域角点须按顺序构成严格凸多边形。';
  }
  return '';
}
export function projectionRange(points,axis){
  const values=points.map(p=>dot2(p,axis));
  return [Math.min(...values),Math.max(...values)];
}
export function projectionOverlap([a0,a1],[b0,b1]){
  return Math.min(a1,b1)-Math.max(a0,b0);
}
export function polygonsOverlap(first,second){
  if(first.length<3 || second.length<3)return false;
  // Positive depth on every separating axis distinguishes overlap from touching.
  for(const points of [first,second]){
    for(const [i,a] of points.entries()){
      const b=points[(i+1)%points.length];
      const dx=b[0]-a[0],dy=b[1]-a[1],norm=Math.hypot(dx,dy);
      if(!norm)continue;
      const axis=[-dy/norm,dx/norm];
      if(projectionOverlap(projectionRange(first,axis),projectionRange(second,axis))<=REGION_EPSILON)
        return false;
    }
  }
  return true;
}

export function metres(p,map){return [p[0]*map.resX,p[1]*map.resY];}
export function toGrid(p,map){return [p[0]/map.resX,p[1]/map.resY];}

export function minimumShelfTurn(angle){
  while(angle>Math.PI/2)angle-=Math.PI;
  while(angle<=-Math.PI/2)angle+=Math.PI;
  return angle;
}
export function shelfFrame(shelf,map){
  const points=shelf.corners.map(p=>metres(p,map));
  const g=shelfGeometry(shelf.corners,map.resX,map.resY,shelf.axis);
  const u=[Math.cos(g.angle),Math.sin(g.angle)];
  // Orient the averaged long axis with its first actual edge; keep every corner index.
  if(dot2(points[g.axis+1],u)<dot2(points[g.axis],u)){u[0]*=-1;u[1]*=-1;}
  const sign=Math.sign(twiceArea(points));
  return {...g,points,center:quadCenter(points),u,v:[-sign*u[1],sign*u[0]]};
}

export function insetShelfCorners([p1,p2,,p4], pixels){
  const ux=p2[0]-p1[0], uy=p2[1]-p1[1];
  const vx=p4[0]-p1[0], vy=p4[1]-p1[1];
  const area=Math.abs(ux*vy-uy*vx);
  if(!area)return null;
  // Anisotropic grid spacing can turn the metric rectangle into a
  // parallelogram. Offset each edge by its perpendicular grid distance.
  const u=pixels*Math.hypot(vx,vy)/area, v=pixels*Math.hypot(ux,uy)/area;
  if(u>=.5 || v>=.5)return null;
  return [[u,v],[1-u,v],[1-u,1-v],[u,1-v]].map(([a,b])=>
    [p1[0]+a*ux+b*vx,p1[1]+a*uy+b*vy]);
}
