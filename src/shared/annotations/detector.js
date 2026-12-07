import {
  hitQuad, insetShelfCorners, minimumShelfTurn, polygonsOverlap, projectionOverlap,
  polygonError, projectionRange, quadError, shelfFrame, shelfGeometry, twiceArea,
} from './geometry.js';
import { recognitionMethods } from './recognition-methods.js';
import { fitSparseLayout, sparseLayoutEvidence } from './sparse-layout.js';

// Coordinates are grid-cell centres. Orientations are fitted in metric space.
// A wall usually has unexplored cells along one side. A freestanding
// candidate should have mapped aisle space along both long faces.
function hasShelfAisles(f,grid,width,height,rx,ry) {
  const c=Math.cos(f.angle),s=Math.sin(f.angle);
  for(const side of [-1,1]){
    let mapped=0;
    for(let j=0;j<19;j++){
      const u=f.length*(j/18-.5)*.9,v=side*(f.depth/2+.22);
      const x=Math.round(f.cx+(u*c-v*s)/rx),y=Math.round(f.cy+(u*s+v*c)/ry);
      if(x>=0 && x<width && y>=0 && y<height && grid[y*width+x]>0)mapped++;
    }
    if(mapped<13)return false;
  }
  return true;
}

export function detectShelves(grid, width, height, rx, ry) {
  const candidates = [];
  function fit(points) {
    let sx=0, sy=0, xx=0, xy=0, yy=0;
    const coords=points.map(i => [(i%width)*rx, Math.floor(i/width)*ry]);
    for (const [x,y] of coords) {sx+=x; sy+=y; xx+=x*x; xy+=x*y; yy+=y*y;}
    const n=coords.length;
    const direction=Math.atan2(2*(xy-sx*sy/n),xx-yy-(sx*sx-sy*sy)/n)/2;
    let best=null;
    for(let k=-16;k<=16;k++){
      const angle=direction+k*Math.PI/360, c=Math.cos(angle), s=Math.sin(angle);
      let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
      for(const [x,y] of coords){
        const u=x*c+y*s,v=-x*s+y*c;
        l=Math.min(l,u);r=Math.max(r,u);b=Math.min(b,v);t=Math.max(t,v);
      }
      const du=(Math.abs(c)*rx+Math.abs(s)*ry)/2, dv=(Math.abs(s)*rx+Math.abs(c)*ry)/2;
      l-=du;r+=du;b-=dv;t+=dv;
      const area=(r-l)*(t-b);
      if(!best || area<best.area){
        best={area,length:r-l,depth:t-b,angle, corners:[[l,t],[r,t],[r,b],[l,b]].map(([u,v])=>[(u*c-v*s)/rx,(u*s+v*c)/ry])};
      }
    }
    return best;
  }
  // Join small breaks at several radii. Keep the original returns for the fit.
  function components(radius) {
    const mask=new Uint8Array(grid.length), queue=new Int32Array(grid.length);
    for(let i=0;i<grid.length;i++) if(grid[i]<0){
      const x=i%width,y=Math.floor(i/width);
      for(let dy=-radius;dy<=radius;dy++){
        const row=y+dy;
        if(row>=0 && row<height) mask.fill(1,row*width+Math.max(0,x-radius),row*width+Math.min(width,x+radius+1));
      }
    }
    for(let i=0;i<mask.length;i++) {
      if(!mask[i]) continue;
      let head=0,tail=1;queue[0]=i;mask[i]=0;
      const points=[];
      function visit(j){if(mask[j]){mask[j]=0;queue[tail++]=j;}}
      while(head<tail){
        const j=queue[head++],x=j%width;
        if(grid[j]<0)points.push(j);
        if(x)visit(j-1);
        if(x+1<width)visit(j+1);
        if(j>=width)visit(j-width);
        if(j+width<mask.length)visit(j+width);
      }
      const echoArea=points.length*rx*ry;
      if(echoArea<.14 || echoArea>11)continue;
      const f=fit(points);
      if(f.depth<.30 || f.depth>1.35 || f.length<1.65 || f.length>13 || f.length/f.depth<2.6 || echoArea/f.area<.105)continue;
      candidates.push(f);
    }
  }
  for(const radius of [0,1,2,3])components(radius);
  const kept=[];
  for(const f of candidates.sort((a,b)=>b.area-a.area)){
    const [p,q,,v]=f.corners;
    f.cx=(q[0]+v[0])/2;f.cy=(q[1]+v[1])/2;
    if(kept.some(g=>{
      const dx=(f.cx-g.cx)*rx,dy=(f.cy-g.cy)*ry,c=Math.cos(g.angle),s=Math.sin(g.angle);
      return Math.abs(dx*c+dy*s)<g.length/2+.1 && Math.abs(-dx*s+dy*c)<g.depth/2+.1;
    }))continue;
    kept.push(f);
  }
  // Extend repeated parallel runs by one observed aisle spacing. At a predicted
  // location require measured returns across the long axis before fitting.
  function recover(seed, cx, cy) {
    const c=Math.cos(seed.angle),s=Math.sin(seed.angle), pts=[];
    const halfL=seed.length/2+.07, halfD=seed.depth/2+.07;
    const dx=(Math.abs(c)*halfL+Math.abs(s)*halfD)/rx;
    const dy=(Math.abs(s)*halfL+Math.abs(c)*halfD)/ry;
    const bins=new Set();
    for(let y=Math.max(0,Math.floor(cy-dy));y<=Math.min(height-1,Math.ceil(cy+dy));y++){
      for(let x=Math.max(0,Math.floor(cx-dx));x<=Math.min(width-1,Math.ceil(cx+dx));x++){
        if(grid[y*width+x]>=0)continue;
        const px=(x-cx)*rx,py=(y-cy)*ry,u=px*c+py*s,v=-px*s+py*c;
        if(Math.abs(u)>halfL || Math.abs(v)>halfD)continue;
        pts.push(y*width+x);bins.add(Math.floor((u+halfL)/(2*halfL)*12));
      }
    }
    if(bins.size<10 || pts.length*rx*ry<seed.area*.095)return null;
    const f=fit(pts);
    if(f.length<seed.length*.84 || f.depth<seed.depth*.58 || Math.abs(Math.sin(f.angle-seed.angle))>.10)return null;
    f.cx=(f.corners[0][0]+f.corners[2][0])/2;f.cy=(f.corners[0][1]+f.corners[2][1])/2;
    return f;
  }
  const recovered=[];
  for(const seed of kept){
    const c=Math.cos(seed.angle),s=Math.sin(seed.angle);
    for(const peer of kept){
      if(seed===peer || Math.abs(peer.length-seed.length)>.25 || Math.abs(Math.sin(peer.angle-seed.angle))>.12)continue;
      const dx=(seed.cx-peer.cx)*rx,dy=(seed.cy-peer.cy)*ry;
      if(Math.abs(dx*c+dy*s)>.45 || Math.abs(-dx*s+dy*c)<.9 || Math.abs(-dx*s+dy*c)>2.75)continue;
      for(const sign of [-1,1]){
        for(let k=1;k<=2;k++){
          const x=seed.cx+sign*k*dx/rx,y=seed.cy+sign*k*dy/ry;
          const match=[...kept,...recovered].find(g=>Math.hypot((g.cx-x)*rx,(g.cy-y)*ry)<.47 && Math.abs(g.length-seed.length)<.23);
          if(match)continue;
          const f=recover(seed,x,y);
          if(!f)break;
          recovered.push(f);
        }
      }
    }
  }
  const result=[];
  for(const f of [...kept,...recovered].sort((a,b)=>b.length-a.length)){
    if(!hasShelfAisles(f,grid,width,height,rx,ry))continue;
    if(result.some(g=>{
      const dx=(f.cx-g.cx)*rx,dy=(f.cy-g.cy)*ry,c=Math.cos(g.angle),s=Math.sin(g.angle);
      return Math.abs(dx*c+dy*s)<g.length/2 && Math.abs(-dx*s+dy*c)<g.depth/2;
    }))continue;
    result.push(f);
  }
  result.sort((a,b)=>b.cy-a.cy || a.cx-b.cx);
  return result.map(f=>{
    const peers=localShelfPeers(f,result,rx,ry);
    if(!peers.length)return f;
    const body=trimShelfSides(f,peers,grid,width,height,rx,ry);
    const corrected=trimShelfEnds(body,peers,grid,width,height,rx,ry);
    if(corrected!==f)corrected.originalCorners=f.corners;
    return corrected;
  });
}

export const localFitMethods=[{
  ...recognitionMethods.contour,reference:null,
  fit({grid,width,height,resX,resY}){
    return detectShelves(grid,width,height,resX,resY).map(({corners,length,depth})=>
      ({corners,measurements:{length,depth}}));
  }
},{
  ...recognitionMethods['sparse-pairs'],reference:null,padding:1.15,fit:fitManualSparsePairs
}];

function cropBounds(polygon,map,padding=0){
  const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
  return [
    Math.max(0,Math.floor(Math.min(...xs)-padding/map.resX)),
    Math.max(0,Math.floor(Math.min(...ys)-padding/map.resY)),
    Math.min(map.width-1,Math.ceil(Math.max(...xs)+padding/map.resX)),
    Math.min(map.height-1,Math.ceil(Math.max(...ys)+padding/map.resY)),
  ];
}

function cropRaster(grid,map,bounds,padding){
  const [x0,y0,x1,y1]=cropBounds(bounds,map,padding);
  const width=x1-x0+1,height=y1-y0+1;
  const crop=new Int8Array(width*height);
  for(let y=0;y<height;y++){
    const start=(y0+y)*map.width+x0;
    crop.set(grid.subarray(start,start+width),y*width);
  }
  return {grid:crop,width,height,resX:map.resX,resY:map.resY,origin:[x0,y0],
    artificialEdges:{left:x0>0,right:x1<map.width-1,bottom:y0>0,top:y1<map.height-1}};
}

function fitManualSparsePairs(crop,{target,contains}){
  const {origin:[x0,y0],resX,resY}=crop;
  const clusters=sparseEchoClusters(crop).filter(point=>contains([x0+point.x/resX,y0+point.y/resY]));
  const legacy=fitSparseShelfPairs(crop,clusters,true);
  return fitSparseLayout({map:crop,clusters,legacy,target:target.map(([x,y])=>[x-x0,y-y0])});
}

function localSparseFits({grid,map,target,referenceBoundary,method}){
  const reference=!polygonError(referenceBoundary,map) &&
    target.every(point=>hitQuad(point,referenceBoundary))?referenceBoundary:null;
  const run=(bounds,contains)=>{
    const crop=cropRaster(grid,map,bounds,method.padding);
    return {...method.fit(crop,{target,contains}),origin:crop.origin};
  };
  if(reference){
    const initial=run(reference,point=>hitQuad(point,reference));
    if(initial.hasReference)return initial;
  }
  const [left,bottom,right,top]=cropBounds(target,map,10);
  const halo=[[left,bottom],[right,top]];
  return run([...(reference??[]),...halo],([x,y])=>
    (x>=left && x<=right && y>=bottom && y<=top) || Boolean(reference && hitQuad([x,y],reference)));
}

function targetCandidates({fits,origin:[x0,y0]},target,map,insetCorners){
  const candidates=[];
  let clipped=0;
  for(const {corners:local,measurements,evidence,adoptable} of fits){
    if(!Array.isArray(local) || local.length!==4 || !local.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite)))continue;
    const translate=([x,y])=>[x+x0,y+y0];
    const translated=local.map(translate);
    const raw=twiceArea(translated)>0?[translated[0],translated[3],translated[2],translated[1]]:translated;
    // Check the fitted bounds before the one-cell inset can hide a cut.
    if(!raw.every(p=>hitQuad(p,target))){
      if(polygonsOverlap(raw,target))clipped++;
      continue;
    }
    if(quadError(raw,-1,map))continue;
    const corners=insetCorners(raw,1);
    if(!corners || quadError(corners,-1,map))continue;
    const candidate={corners,...shelfGeometry(corners,map.resX,map.resY),measurements};
    if(adoptable!==undefined)candidate.adoptable=adoptable;
    if(evidence)candidate.evidence={...evidence,stations:evidence.stations.map(station=>
      ({...station,points:station.points.map(translate)}))};
    candidates.push(candidate);
  }
  return {candidates,clipped};
}

export function runLocalFit({methodId,grid,map,boxCorners,regionBoundary,referenceBoundary,
  insetCorners=insetShelfCorners,reference,methods=localFitMethods}){
  const reject=error=>({candidates:[],clipped:0,error});
  const method=methods.find(item=>item.id===methodId);
  if(!method)return reject('识别方法不可用。');
  if(method.reference && reference==null)return reject('请先选择此识别方法所需的参照。');
  if(grid?.length!==map.width*map.height)return reject('请先打开有效的栅格地图。');
  const target=regionBoundary??boxCorners;
  const error=regionBoundary===undefined
    ?quadError(Array.isArray(boxCorners)?boxCorners:[],-1,map)
    :polygonError(regionBoundary,map);
  if(error)return reject(error);
  if(method.fit===fitManualSparsePairs){
    const result=localSparseFits({grid,map,target,referenceBoundary:regionBoundary??referenceBoundary,method});
    return targetCandidates(result,target,map,insetCorners);
  }
  const crop=cropRaster(grid,map,target,method.padding??.35);
  const fits=method.fit({...crop,boxCorners:target.map(p=>p.slice()),reference});
  return targetCandidates({fits,origin:crop.origin},target,map,insetCorners);
}

function sparseEchoClusters({grid,width,height,resX,resY,artificialEdges}){
  const seen=new Uint8Array(grid.length);
  const queue=new Int32Array(grid.length);
  const clusters=[];
  for(let start=0;start<grid.length;start++){
    if(seen[start] || grid[start]>=0)continue;
    let head=0,tail=1;
    let left=width,right=0,bottom=height,top=0,sumX=0,sumY=0;
    queue[0]=start;seen[start]=1;
    while(head<tail){
      const index=queue[head++],x=index%width,y=Math.floor(index/width);
      left=Math.min(left,x);right=Math.max(right,x);
      bottom=Math.min(bottom,y);top=Math.max(top,y);
      sumX+=x;sumY+=y;
      for(let ny=Math.max(0,y-1);ny<=Math.min(height-1,y+1);ny++){
        for(let nx=Math.max(0,x-1);nx<=Math.min(width-1,x+1);nx++){
          const next=ny*width+nx;
          if(!seen[next] && grid[next]<0){seen[next]=1;queue[tail++]=next;}
        }
      }
    }
    const spanX=(right-left+1)*resX,spanY=(top-bottom+1)*resY;
    if(Math.hypot(spanX,spanY)>.94)continue;
    if(artificialEdges &&
      ((artificialEdges.left && left===0) || (artificialEdges.right && right===width-1) ||
       (artificialEdges.bottom && bottom===0) || (artificialEdges.top && top===height-1)))continue;
    clusters.push({x:sumX*resX/tail,y:sumY*resY/tail,
      compact:Math.max(spanX,spanY)<=.32, cells:Array.from(queue.subarray(0,tail))});
  }
  return clusters;
}

function sparseShelfDirections(clusters){
  const bins=new Map(),step=1.35;
  const count=60, votes=new Uint32Array(count);
  const key=(x,y)=>x+','+y;
  for(const p of clusters){
    if(!p.compact)continue;
    const col=Math.floor(p.x/step),row=Math.floor(p.y/step);
    for(let y=row-1;y<=row+1;y++)for(let x=col-1;x<=col+1;x++){
      for(const q of bins.get(key(x,y))??[]){
        const dx=p.x-q.x,dy=p.y-q.y,d2=dx*dx+dy*dy;
        if(d2<.55**2 || d2>step**2)continue;
        const angle=(Math.atan2(dy,dx)+Math.PI)%Math.PI;
        votes[Math.round(angle*count/Math.PI)%count]++;
      }
    }
    const name=key(col,row);
    if(!bins.has(name))bins.set(name,[]);
    bins.get(name).push(p);
  }
  const vote=i=>votes[(i+count)%count];
  const peaks=Array.from(votes,(_,i)=>({i,score:vote(i-1)+2*vote(i)+vote(i+1)}))
    .sort((a,b)=>b.score-a.score);
  const directions=[];
  for(const peak of peaks){
    if(peak.score<Math.max(6,peaks[0].score*.18) || directions.length===4)break;
    const angle=(peak.i+(vote(peak.i+1)-vote(peak.i-1))/peak.score)*Math.PI/count;
    if(directions.every(previous=>Math.abs(Math.sin(angle-previous))>.22))directions.push(angle);
  }
  return directions.flatMap(angle=>[-3,-2,-1,0,1,2,3].map(delta=>angle+delta*Math.PI/180));
}

function sparseEchoPairs(clusters,project,map,measure=false){
  const points=clusters.filter(p=>p.compact).map(p=>project(p.x,p.y)).sort((a,b)=>a[0]-b[0]);
  const pairs=[];
  for(let i=0;i<points.length;i++){
    const [u,v]=points[i];
    for(let j=i+1;j<points.length;j++){
      const [along,across]=points[j];
      if(along-u>.16)break;
      const depth=Math.abs(across-v);
      if(depth>=.30 && depth<=.74){
        const pair={u:(u+along)/2,v:(v+across)/2,depth};
        if(measure)pair.points=[points[i],points[j]];
        pairs.push(pair);
      }
    }
  }
  // A transverse end return can join the two sides in one component.
  for(const cluster of clusters){
    if(cluster.compact)continue;
    const echoes=cluster.cells.map(i=>project((i%map.width)*map.resX,Math.floor(i/map.width)*map.resY));
    const [u0,u1]=projectionRange(echoes,[1,0]),[v0,v1]=projectionRange(echoes,[0,1]);
    if(u1-u0<=.25 && v1-v0>=.32 && v1-v0<=.74){
      const pair={u:(u0+u1)/2,v:(v0+v1)/2,depth:v1-v0,cap:true};
      if(measure)pair.points=[echoes.find(p=>p[1]===v0),echoes.find(p=>p[1]===v1)];
      pairs.push(pair);
    }
  }
  return pairs.sort((a,b)=>a.u-b.u);
}

function sparsePairRuns(pairs,at){
  const bands=new Map();
  for(const p of pairs){
    // Overlapping metric bands keep a track intact across a bin edge.
    for(const index of [Math.round(p.v/.10)-1,Math.round(p.v/.10),Math.round(p.v/.10)+1]){
      if(!bands.has(index))bands.set(index,[]);
      bands.get(index).push(p);
    }
  }
  const runs=[];
  for(const [index,band] of bands){
    if(band.length<6)continue;
    const center=index*.10, groups=[];
    for(const p of band){
      let group=groups.at(-1);
      if(!group || p.u-group.start>.22){group={start:p.u,p};groups.push(group);}
      else if(Math.abs(p.v-center)<Math.abs(group.p.v-center))group.p=p;
    }
    if(groups.length<6)continue;
    const sequence=groups.map(group=>group.p), pitchVotes=new Map();
    for(let i=0;i<sequence.length;i++)for(let j=i+1;j<sequence.length;j++){
      const gap=sequence[j].u-sequence[i].u;
      if(gap>1.42)break;
      if(gap<.52)continue;
      const bucket=Math.round(gap/.08);
      const entry=pitchVotes.get(bucket)??{sum:0,count:0};
      entry.sum+=gap;entry.count++;pitchVotes.set(bucket,entry);
    }
    const pitches=[...pitchVotes.values()].filter(entry=>entry.count>=4)
      .sort((a,b)=>b.count-a.count).slice(0,3).map(entry=>entry.sum/entry.count);
    for(const pitch of pitches){
      const tolerance=Math.min(.20,pitch*.22);
      const consumed=new Set();
      for(let i=0;i<sequence.length;i++){
        if(consumed.has(i))continue;
        const first=sequence[i], run=[first];
        let slots=1,last=first;
        for(let j=i+1;j<sequence.length;j++){
          const next=sequence[j],gap=next.u-last.u;
          const steps=Math.round(gap/pitch);
          if(gap>2*pitch+tolerance)break;
          if(steps<1 || Math.abs(gap-steps*pitch)>tolerance)continue;
          const u=(last.u+next.u)/2,v=(last.v+next.v)/2,depth=(last.depth+next.depth)/2;
          // A skipped pair can be bridged only with a measured one-sided echo.
          if(steps===2 && ![-1,1].some(side=>[-.08,0,.08].some(du=>
            [-.06,0,.06].some(dv=>at(u+du,v+side*depth/2+dv)<0))))break;
          // A solid occupied cross-section between repeated groups separates runs.
          const across=[-.42,-.21,0,.21,.42];
          const sections=[.30,.50,.70].filter(t=>across.filter(f=>
            at(last.u+gap*t,last.v+(next.v-last.v)*t+f*depth)<0).length>=4).length;
          if(sections>=2)break;
          consumed.add(j);run.push(next);slots+=steps;last=next;
        }
        if(run.length>=6 && run.length/slots>=.70)runs.push({run,slots});
      }
    }
  }
  return runs;
}

// A wall beside two returns can supply a spurious final pair exactly on pitch.
function sparseEndAtWall(point,sign,at){
  for(let distance=.30;distance<=.83;distance+=.05){
    const u=point.u+sign*distance;
    const values=[-1.10,-.75,-.35,0,.35,.75,1.10].map(r=>at(u,point.v+r*point.depth));
    if(values.includes(null))break;
    if(values.filter(value=>value<=0).length>=6)return true;
  }
  return false;
}

function legacySparseEvidence(supported,pitch,gridPoint,at,center,depth){
  const stations=[];
  for(const [i,p] of supported.entries()){
    const previous=supported[i-1];
    if(previous){
      const steps=Math.round((p.u-previous.u)/pitch);
      for(let step=1;step<steps;step++){
        const u=previous.u+(p.u-previous.u)*step/steps;
        const hit=[-1,1].flatMap(side=>[-.08,0,.08].flatMap(du=>[-.06,0,.06].map(dv=>
          [u+du,center(u)+side*depth/2+dv]))).find(point=>at(...point)<0);
        stations.push({kind:hit?'single':'missing',points:hit?[gridPoint(...hit).map(Math.round)]:[]});
      }
    }
    stations.push({kind:'paired',points:p.points.map(point=>gridPoint(...point))});
  }
  return sparseLayoutEvidence(stations,false,'legacy');
}

function fitSparseShelfPairs(map,clusters=sparseEchoClusters(map),measure=false){
  const {grid,width,height,resX,resY}=map;
  const proposals=[];
  for(const angle of sparseShelfDirections(clusters)){
    const c=Math.cos(angle),s=Math.sin(angle);
    const project=(x,y)=>[x*c+y*s,-x*s+y*c];
    const gridPoint=(u,v)=>[(u*c-v*s)/resX,(u*s+v*c)/resY];
    const at=(u,v)=>{
      const point=gridPoint(u,v),x=Math.round(point[0]),y=Math.round(point[1]);
      return x>=0 && y>=0 && x<width && y<height?grid[y*width+x]:null;
    };
    const pairs=sparseEchoPairs(clusters,project,map,measure);
    for(const fit of sparsePairRuns(pairs,at)){
      const run=fit.run.slice();
      let slots=fit.slots;
      const pitch=(run.at(-1).u-run[0].u)/(slots-1);
      const widths=run.map(p=>p.depth).sort((a,b)=>a-b);
      const bodyDepth=widths[widths.length>>1];
      const mayBeWall=point=>point.cap || point.depth<bodyDepth*.85;
      if(mayBeWall(run[0]) && sparseEndAtWall(run[0],-1,at)){
        const removed=run.shift();
        slots-=Math.round((run[0].u-removed.u)/pitch);
      }
      if(mayBeWall(run.at(-1)) && sparseEndAtWall(run.at(-1),1,at)){
        const removed=run.pop();
        slots-=Math.round((removed.u-run.at(-1).u)/pitch);
      }
      if(run.length<6 || run.length/slots<.70)continue;
      const meanU=run.reduce((sum,p)=>sum+p.u,0)/run.length;
      const sumSquares=run.reduce((sum,p)=>sum+(p.u-meanU)**2,0);
      const fittedSide=sign=>{
        const slope=run.reduce((sum,p)=>sum+(p.u-meanU)*(p.v+sign*p.depth/2),0)/sumSquares;
        const positions=run.map(p=>p.v+sign*p.depth/2-(p.u-meanU)*slope).sort((a,b)=>a-b);
        return {slope,position:positions[positions.length>>1]};
      };
      const left=fittedSide(-1),right=fittedSide(1);
      const slope=(left.slope+right.slope)/2,meanV=(left.position+right.position)/2;
      const depth=right.position-left.position;
      if(Math.abs(slope)>.085 || Math.abs(left.slope-right.slope)>.055)continue;
      const center=u=>meanV+(u-meanU)*slope;
      // Reject pairs which drift laterally or switch to the next parallel return.
      const supported=run.filter(p=>Math.abs(p.v-center(p.u))<=.13 && Math.abs(p.depth-depth)<=.20);
      if(supported.length<6 || supported.length/slots<.70 || !supported.includes(run[0]) || !supported.includes(run.at(-1)))continue;
      const start=run[0].u,end=run.at(-1).u;
      const blocked=side=>Array.from({length:21},(_,i)=>start+(end-start)*(i+.5)/21)
        .filter(u=>at(u,center(u)+side*(depth/2+.26))<=0).length;
      if(blocked(-1)>6 || blocked(1)>6)continue;
      const margin=Math.max(.07,Math.min(.11,Math.max(resX,resY)*1.5));
      const edgeU=(u,sign)=>{
        let extreme=u;
        const step=Math.min(resX,resY)/2;
        for(let d=step;d<=.18;d+=step){
          const along=u+sign*d;
          for(let v=-depth/2-margin;v<=depth/2+margin;v+=step){
            if(at(along,center(along)+v)<0){extreme=along;break;}
          }
        }
        return extreme+sign*step;
      };
      const u0=edgeU(start,-1),u1=edgeU(end,1);
      const ax=Math.atan(slope),along=[Math.cos(ax),Math.sin(ax)],across=[-along[1],along[0]];
      const bounds=[u0*along[0]+center(u0)*along[1],u1*along[0]+center(u1)*along[1]];
      const middle=meanU*across[0]+meanV*across[1],halfDepth=depth/2+margin;
      const corners=[[bounds[0],middle+halfDepth],[bounds[1],middle+halfDepth],
        [bounds[1],middle-halfDepth],[bounds[0],middle-halfDepth]].map(([u,v])=>
        gridPoint(u*along[0]+v*across[0],u*along[1]+v*across[1]));
      const proposal={corners,score:supported.length+Number(Boolean(run[0].cap))+Number(Boolean(run.at(-1).cap)),
        error:supported.reduce((sum,p)=>sum+Math.abs(p.v-center(p.u)),0)/supported.length,
        measurements:{groups:slots,pairedGroups:supported.length,pitch}};
      if(measure)proposal.evidence=legacySparseEvidence(supported,pitch,gridPoint,at,center,depth);
      proposals.push(proposal);
    }
  }
  const results=[];
  for(const proposal of proposals.sort((a,b)=>b.score-a.score || a.error-b.error)){
    const {corners,measurements,evidence}=proposal;
    if(results.some(peer=>polygonsOverlap(peer.corners,corners)))continue;
    const fit={corners,measurements,...shelfGeometry(corners,resX,resY)};
    if(evidence)Object.assign(fit,{evidence,adoptable:true});
    results.push(fit);
  }
  return results.sort((a,b)=>a.cx-b.cx || b.cy-a.cy).map(f=>{
    const peers=localShelfPeers(f,results,resX,resY).filter(g=>{
      const dx=(g.cx-f.cx)*resX,dy=(g.cy-f.cy)*resY;
      const aisle=Math.abs(-dx*Math.sin(f.angle)+dy*Math.cos(f.angle))-(f.depth+g.depth)/2;
      return aisle>=.24 && Math.abs(g.depth-f.depth)<=.20 && Math.abs(Math.sin(g.angle-f.angle))<=.08;
    });
    // Nearby independent fits corroborate the row without inventing a shelf or its ends.
    const {corners,evidence,adoptable}=f;
    const fit={corners,measurements:{...f.measurements,alignedNeighbours:peers.length}};
    return evidence?{...fit,evidence,adoptable}:fit;
  });
}

// Check both ends against the original grid, including beyond the tile.
// A wide obstacle crossing both aisles is a wall. Isolated shelf-width
// echoes in the open part of the next pitch leave the length uncertain.
function autoSparseEndClosed(f,sign,at,step){
  const {pitch}=f.measurements;
  const half=f.depth/2+.075,aisle=.42;
  const sections=[];
  for(let gap=.20*pitch;gap<=2*pitch;gap+=step){
    const u=sign*(f.length/2+gap);
    let width=0,occupied=0,free=0;
    for(let v=-half;v<=half;v+=step){
      const value=at(u,v);
      width++;
      if(value<0)occupied++;
      if(value>0)free++;
    }
    const flank=side=>{
      let count=0,blocked=0;
      for(let v=half+.10;v<=half+aisle;v+=step){
        count++;
        if([-.075,0,.075].some(delta=>at(u+delta,side*v)<0))blocked++;
      }
      return blocked>=.60*count;
    };
    sections.push({gap,occupied:occupied/width,free:free/width,wall:flank(-1)&&flank(1)});
  }
  const wall=sections.find(section=>section.wall);
  const openEnd=(wall?.gap??2*pitch)-.12;
  const echoes=[];
  let echo=null;
  for(const section of sections){
    if(section.gap>=openEnd)break;
    if(section.occupied===0){
      echo=null;
      continue;
    }
    if(echo){
      echo.coverage=Math.max(echo.coverage,section.occupied);
    }else{
      echo={gap:section.gap,coverage:section.occupied};
      echoes.push(echo);
    }
  }
  const firstEcho=echoes[0]?.gap??openEnd;
  const freeRun=sections.filter(section=>section.gap<Math.min(firstEcho,1.25*pitch));
  const clear=freeRun.filter(section=>section.free>=.85).length*step;
  if(clear<.42*pitch)return false;
  return echoes.every(({gap,coverage})=>
    coverage>=.60 && (wall || gap>=1.4*pitch));
}

export function detectAutoSparseShelves(map,baseShelves){
  const {grid,width,height,resX,resY}=map;
  if(grid?.length!==width*height || ![resX,resY].every(res=>Number.isFinite(res) && res>0))return [];

  // A 48 m window with 18 m overlap keeps a full long rack and its aisles
  // in at least one window while each hall votes on its own directions.
  const cols=Math.ceil(48/resX),rows=Math.ceil(48/resY);
  const stepX=Math.max(1,Math.floor(30/resX)),stepY=Math.max(1,Math.floor(30/resY));
  const fits=[];
  for(let y0=0;y0<height;y0+=stepY){
    const tileHeight=Math.min(rows,height-y0);
    for(let x0=0;x0<width;x0+=stepX){
      const tileWidth=Math.min(cols,width-x0),tileGrid=new Int8Array(tileWidth*tileHeight);
      for(let y=0;y<tileHeight;y++){
        const start=(y0+y)*width+x0;
        tileGrid.set(grid.subarray(start,start+tileWidth),y*tileWidth);
      }
      for(const fit of fitSparseShelfPairs({grid:tileGrid,width:tileWidth,height:tileHeight,resX,resY})){
        const corners=fit.corners.map(([x,y])=>[x+x0,y+y0]);
        const margin=Math.min(...fit.corners.map(([x,y])=>Math.min(
          x*resX,y*resY,(tileWidth-1-x)*resX,(tileHeight-1-y)*resY)));
        fits.push({corners,measurements:fit.measurements,margin,...shelfGeometry(corners,resX,resY)});
      }
      if(x0+tileWidth===width)break;
    }
    if(y0+tileHeight===height)break;
  }

  const peers=[...fits,...baseShelves];
  const results=[];
  for(const f of fits.sort((a,b)=>b.measurements.pairedGroups-a.measurements.pairedGroups || b.margin-a.margin)){
    const {groups,pairedGroups}=f.measurements;
    if(f.length<12 || pairedGroups<13 || pairedGroups/groups<.85)continue;
    if(baseShelves.some(g=>polygonsOverlap(f.corners,g.corners)) ||
       results.some(g=>polygonsOverlap(f.corners,g.corners)))continue;
    if(!hasShelfAisles(f,grid,width,height,resX,resY))continue;
    if(!localShelfPeers(f,peers,resX,resY).some(g=>Math.abs(Math.sin(g.angle-f.angle))<=.08))continue;

    const c=Math.cos(f.angle),s=Math.sin(f.angle);
    const at=(u,v)=>{
      const x=Math.round(f.cx+(u*c-v*s)/resX),y=Math.round(f.cy+(u*s+v*c)/resY);
      return x>=0 && y>=0 && x<width && y<height?grid[y*width+x]:null;
    };
    const step=Math.min(.05,resX/2,resY/2);
    if([-1,1].every(sign=>autoSparseEndClosed(f,sign,at,step))){
      const {margin,...candidate}=f;
      results.push(candidate);
    }
  }
  return results.sort((a,b)=>a.cx-b.cx || b.cy-a.cy);
}

// Refine existing candidates after their stable, position-based ordering. Each
// fit uses the candidate's own returns; neighbours only corroborate its scale
// and local direction, including rows whose heading changes from rack to rack.
function localShelfPeers(f,shelves,rx,ry){
  const c=Math.cos(f.angle),s=Math.sin(f.angle);
  return shelves.filter(g=>{
    if(g===f || Math.abs(Math.sin(g.angle-f.angle))>.26)return false;
    const dx=(g.cx-f.cx)*rx, dy=(g.cy-f.cy)*ry;
    const along=Math.abs(dx*c+dy*s), across=Math.abs(-dx*s+dy*c);
    return across>=.8 && across<=4.5 && along<=.75 && Math.abs(g.length-f.length)<=1.15;
  });
}

function trimShelfSides(f, peers, grid, width, height, rx, ry) {
  const c=Math.cos(f.angle), s=Math.sin(f.angle);
  const points=[];
  const xs=f.corners.map(p=>p[0]), ys=f.corners.map(p=>p[1]);
  const x0=Math.max(0,Math.ceil(Math.min(...xs))),x1=Math.min(width-1,Math.floor(Math.max(...xs)));
  const y0=Math.max(0,Math.ceil(Math.min(...ys))),y1=Math.min(height-1,Math.floor(Math.max(...ys)));
  for(let y=y0;y<=y1;y++){
    for(let x=x0;x<=x1;x++){
      if(grid[y*width+x]>=0)continue;
      const dx=(x-f.cx)*rx, dy=(y-f.cy)*ry;
      const u=dx*c+dy*s, v=-dx*s+dy*c;
      if(Math.abs(u)<=f.length/2 && Math.abs(v)<=f.depth/2)points.push([u,v]);
    }
  }
  const median=values=>{
    const a=values.slice().sort((a,b)=>a-b), mid=Math.floor(a.length/2);
    return (a[mid]+a[(a.length-1)>>1])/2;
  };
  // A stool can occupy several adjacent slices. Estimate the slope of each
  // long face separately from widely spaced slices to limit its leverage.
  const count=Math.min(24,Math.max(8,Math.floor(f.length/.28)));
  const slices=Array.from({length:count},(_,i)=>({u:((i+.5)/count-.5)*f.length,lo:Infinity,hi:-Infinity,n:0}));
  for(const [u,v] of points){
    const bin=slices[Math.min(count-1,Math.max(0,Math.floor((u/f.length+.5)*count)))];
    bin.lo=Math.min(bin.lo,v);bin.hi=Math.max(bin.hi,v);bin.n++;
  }
  const faces=slices.filter(bin=>bin.n>=3);
  if(faces.length<count*.7)return f;
  function faceSlope(side){
    const slopes=[];
    for(const a of faces)for(const b of faces){
      if(b.u-a.u>=f.length*.30)slopes.push((b[side]-a[side])/(b.u-a.u));
    }
    return median(slopes);
  }
  const loSlope=faceSlope('lo'), hiSlope=faceSlope('hi');
  if(Math.abs(loSlope-hiSlope)>.085)return f;
  const angle=Math.atan((loSlope+hiSlope)/2), ca=Math.cos(angle), sa=Math.sin(angle);
  const cell=Math.max(rx,ry);
  const lows=faces.map(b=>b.lo*ca-b.u*sa), highs=faces.map(b=>b.hi*ca-b.u*sa);
  const lo=median(lows),hi=median(highs);
  const supported=(values,centre)=>values.filter(v=>Math.abs(v-centre)<=cell*1.6).length>=values.length*.60;
  if(!supported(lows,lo) || !supported(highs,hi) || hi-lo<.22)return f;
  const localAngle=f.angle+angle;
  if(!peers.some(g=>Math.abs(Math.sin(g.angle-localAngle))<.20 && Math.abs(g.depth-(hi-lo+cell))<.23))return f;

  const pad=Math.max(.10,cell*2);
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
  let firstOutside=Infinity,lastOutside=-Infinity,outsideCount=0,maxExcess=0;
  for(const [u,v] of points){
    const along=u*ca+v*sa, across=v*ca-u*sa;
    const excess=Math.max(lo-across,across-hi);
    if(excess>pad){
      firstOutside=Math.min(firstOutside,along);lastOutside=Math.max(lastOutside,along);
      maxExcess=Math.max(maxExcess,excess);outsideCount++;
    }else{
      left=Math.min(left,along);right=Math.max(right,along);
      bottom=Math.min(bottom,across);top=Math.max(top,across);
    }
  }
  if(outsideCount<3 || maxExcess<1.5*pad || lastOutside-firstOutside>Math.min(1.1,.30*f.length))return f;
  const ux=Math.cos(localAngle),uy=Math.sin(localAngle);
  const cellU=(Math.abs(ux)*rx+Math.abs(uy)*ry)/2, cellV=(Math.abs(uy)*rx+Math.abs(ux)*ry)/2;
  left-=cellU;right+=cellU;bottom-=cellV;top+=cellV;
  const length=right-left,depth=top-bottom;
  if(length<1.65 || depth<.30 || length*depth>=f.area-.04)return f;
  const corners=[[left,top],[right,top],[right,bottom],[left,bottom]].map(([u,v])=>
    [f.cx+(u*ux-v*uy)/rx,f.cy+(u*uy+v*ux)/ry]);
  return {...f,...shelfGeometry(corners,rx,ry),corners,length,depth,area:length*depth,angle:localAngle};
}

// A full-width stool at the end of a rack can have the same two side rails.
// Look for the end of the shelf body on a locally repeated end line. Accept
// it only if the scan has a transverse return there and a hollow stub beyond.
function trimShelfEnds(f,neighbours,grid,width,height,rx,ry){
  const c=Math.cos(f.angle),s=Math.sin(f.angle),cell=Math.max(rx,ry);
  const projected=neighbours.map(g=>{
    const dx=(g.cx-f.cx)*rx,dy=(g.cy-f.cy)*ry;
    const along=dx*c+dy*s,across=-dx*s+dy*c;
    const half=g.length/2*Math.abs(Math.cos(g.angle-f.angle));
    return {across,lo:along-half,hi:along+half};
  });
  if(projected.length<2)return f;

  const at=(u,v)=>{
    const x=Math.round(f.cx+(u*c-v*s)/rx),y=Math.round(f.cy+(u*s+v*c)/ry);
    return x>=0 && x<width && y>=0 && y<height && grid[y*width+x]<0;
  };
  function supportedCut(edge,sign){
    const stub=sign*(sign*f.length/2-edge);
    if(stub<Math.max(.23,4*cell) || stub>Math.min(.85,f.length*.25))return false;
    let interior=0,samples=0;
    for(let u=cell*1.5;u<stub-cell;u+=cell){
      for(let v=-f.depth*.26;v<=f.depth*.26;v+=cell){
        if(at(edge+sign*u,v))interior++;
        samples++;
      }
    }
    if(!samples || interior/samples>.28)return false;
    // Permit a slightly broken or staggered cross-bar at this resolution.
    let spans=0;
    for(let j=0;j<9;j++){
      const v=f.depth*(j/8-.5)*.80;
      if([-1.5,-.5,.5,1.5].some(k=>at(edge+k*cell,v)))spans++;
    }
    return spans>=6;
  }
  function end(side,sign){
    const original=sign*f.length/2;
    const possible=projected.filter(p=>sign*(original-p[side])>.18)
      .sort((a,b)=>Math.abs(a.across)-Math.abs(b.across));
    for(let i=0;i<possible.length;i++)for(const b of possible.slice(i+1)){
      const a=possible[i],gap=b.across-a.across;
      if(Math.abs(gap)<.75 || Math.abs((b[side]-a[side])/gap)>.10)continue;
      const edge=a[side]-a.across*(b[side]-a[side])/gap;
      if(Math.abs(edge-a[side])>.19)continue;
      // The end rail can lie a cell to either side of the predicted row line.
      for(const delta of [0,cell,-cell]){
        if(supportedCut(edge+delta,sign))return edge+delta;
      }
    }
    return original;
  }
  const lo=end('lo',-1),hi=end('hi',1);
  if(lo===-f.length/2 && hi===f.length/2 || hi-lo<1.65)return f;
  const corners=[[lo,f.depth/2],[hi,f.depth/2],[hi,-f.depth/2],[lo,-f.depth/2]].map(([u,v])=>
    [f.cx+(u*c-v*s)/rx,f.cy+(u*s+v*c)/ry]);
  return {...f,corners,...shelfGeometry(corners,rx,ry),angle:f.angle,area:(hi-lo)*f.depth};
}

function localFitCornerOrder(corners,original,map){
  const winding=Math.sign(twiceArea(original));
  const ordered=Math.sign(twiceArea(corners))===winding?corners:corners.slice().reverse();
  const orders=ordered.map((_,shift)=>{
    const points=ordered.map((_,i)=>ordered[(i+shift)%4]);
    const distances=points.map(([x,y],i)=>Math.hypot(
      (x-original[i][0])*map.resX,(y-original[i][1])*map.resY));
    const error=Math.hypot(...distances)/2;
    return {points,distances,error};
  }).sort((a,b)=>a.error-b.error);
  const [first,second]=orders;
  if(second.error-first.error<.02 || quadError(first.points,winding,map))return null;
  return first;
}

function localFitShelfRelation(a,b){
  if(!polygonsOverlap(a.points,b.points))return '';
  const turn=minimumShelfTurn(b.angle-a.angle);
  if(Math.abs(turn)>Math.PI/12)return 'partial';
  const heading=a.angle+turn/2;
  const along=[Math.cos(heading),Math.sin(heading)],across=[-along[1],along[0]];
  const overlap=axis=>projectionOverlap(projectionRange(a.points,axis),projectionRange(b.points,axis));
  // A short sub-frame of a longer shelf is ambiguous even when wholly contained.
  const sameLength=overlap(along)>=.68*Math.max(a.length,b.length);
  const sameWidth=overlap(across)>=.55*Math.min(a.depth,b.depth);
  return sameLength && sameWidth?'match':'partial';
}

export function classifyLocalShelfFits({candidates,box,shelves,removed=[],merged=[],map}){
  const entries=[...shelves.map(shelf=>({shelf})),
    ...removed.map(shelf=>({shelf,hidden:'已删除'})),
    ...merged.map(shelf=>({shelf,hidden:'已合并'}))]
    .filter(({shelf})=>polygonsOverlap(shelf.corners,box))
    .map(entry=>({...entry,frame:shelfFrame(entry.shelf,map)}));
  const frames=candidates.map(candidate=>shelfFrame(candidate,map));
  const overlaps=frames.map(frame=>entries.flatMap(entry=>{
    const relation=localFitShelfRelation(frame,entry.frame);
    return relation?[{...entry,relation}]:[];
  }));
  const claims=new Map();
  for(const hits of overlaps)for(const {shelf} of hits)claims.set(shelf.id,(claims.get(shelf.id)??0)+1);
  return candidates.map((candidate,i)=>{
    const conflict=(message,targetId)=>({...candidate,status:'conflict',message,targetId});
    const hits=overlaps[i];
    if(!candidate.corners.every(point=>hitQuad(point,box)))return conflict('候选超出选框，请扩大范围重框。');
    if(hits.length>1)return conflict('涉及多个现有书架：'+hits.map(entry=>entry.shelf.id).join('、')+'。');
    const entry=hits[0],id=entry?.shelf.id;
    if(entry?.hidden)return conflict('该位置有'+entry.hidden+'的书架 '+id+'。',id);
    if(claims.get(id)>1)return conflict('多个候选涉及书架 '+id+'，请人工确认。',id);
    if(frames.some((frame,j)=>j!==i && polygonsOverlap(frame.points,frames[i].points)))
      return conflict('与同次识别的其他候选重叠，请缩小选框复核。',id);
    if(!entry)return {...candidate,status:'new'};
    const {corners:baseCorners}=entry.shelf;
    if(!baseCorners.every(point=>hitQuad(point,box)))return conflict('原书架 '+id+' 跨出选框，请扩大范围重框。',id);
    if(entry.relation!=='match')return conflict('只与书架 '+id+' 的部分框重叠，请人工确认。',id);
    const order=localFitCornerOrder(candidate.corners,baseCorners,map);
    if(!order || shelfGeometry(order.points,map.resX,map.resY,entry.frame.axis).axis!==entry.frame.axis)
      return conflict('无法确认书架 '+id+' 的原 P1–P4 对应关系，请手动编辑角点。',id);
    if(order.distances.every(distance=>distance<=.01))return {...candidate,status:'same',targetId:id};
    return {...candidate,status:'match',targetId:id,baseCorners,replacement:order.points,
      message:'保留原四角，勾选后才采用新四角。'};
  });
}

// Supply detached bounds because a legacy caller may explicitly replace the
// base geometry before running the sparse pass.
export function detectBaseShelves(map) {
  const { grid, width, height, resX, resY } = map;
  if (grid?.length !== width * height || ![resX, resY].every(value => Number.isFinite(value) && value > 0)) {
    return { base: [], exclusionBounds: [] };
  }
  const raw = detectShelves(grid, width, height, resX, resY);
  const base = [];
  for (const [index, shelf] of raw.entries()) {
    const id = 'S' + String(index + 1).padStart(3, '0');
    const corners = insetShelfCorners(shelf.corners, 1);
    if (!corners) continue;
    const c = Math.cos(shelf.angle);
    const s = Math.sin(shelf.angle);
    const hasPeer = raw.some(peer => {
      if (peer === shelf) return false;
      const dx = (peer.cx - shelf.cx) * resX;
      const dy = (peer.cy - shelf.cy) * resY;
      const along = dx * c + dy * s;
      return Math.hypot(dx, dy) < 4 && Math.abs(along) < .7 &&
        Math.abs(shelf.length - peer.length) < 1.05 && Math.abs(Math.sin(peer.angle - shelf.angle)) < .12;
    });
    base.push({
      ...shelf,
      ...shelfGeometry(corners, resX, resY, shelf.axis),
      id,
      corners,
      group: hasPeer ? '成排候选' : '待复核',
      originalCorners: shelf.originalCorners && insetShelfCorners(shelf.originalCorners, 1),
    });
  }
  const rawBounds = raw.flatMap(shelf => {
    const corners = shelf.originalCorners;
    return corners ? [shelf, { ...shelfGeometry(corners, resX, resY, shelf.axis), corners }] : [shelf];
  });
  return { base, exclusionBounds: [...rawBounds, ...base.map(shelf => ({ ...shelf }))] };
}

export function loadAutoSparseShelves(grid, exclusionBounds, map) {
  const { width, height, resX, resY } = map;
  return detectAutoSparseShelves({ grid, width, height, resX, resY }, exclusionBounds).flatMap(shelf => {
    const corners = insetShelfCorners(shelf.corners, 1);
    if (!corners || quadError(corners, -1, map)) return [];
    // Anchor the ID to the detected centre before saved geometry is applied.
    const id = 'P' + Math.round(shelf.cx) + '_' + Math.round(shelf.cy);
    return [{ ...shelf, ...shelfGeometry(corners, resX, resY, shelf.axis), id, corners, group: '点列补检' }];
  });
}

export function detectShelfCandidates(map) {
  const { base, exclusionBounds } = detectBaseShelves(map);
  return { base, automatic: loadAutoSparseShelves(map.grid, exclusionBounds, map) };
}

// Call after applying old geometry and adding M-series shelves. Explicit
// membership and merge references preserve P-series IDs they refer to.
export function suppressUnrecordedSparseShelves(candidates, automatic, ids, data, shelfOverrides = data?.shelves) {
  if (!automatic.length) return candidates;
  const deleted = new Set(ids);
  const explicit = new Set(deleted);
  for (const [id, entry] of Object.entries(data?.shelves ?? {})) {
    explicit.add(id);
    if (typeof entry?.mergedInto === 'string') explicit.add(entry.mergedInto);
  }
  for (const region of data?.regions ?? []) {
    if (Array.isArray(region?.shelfIds)) {
      for (const id of region.shelfIds) explicit.add(id);
    }
  }
  const retained = candidates.filter(shelf => {
    const entry = shelfOverrides?.[shelf.id];
    return shelf.id.startsWith('M') || entry?.corners || entry?.mergedInto || deleted.has(shelf.id);
  });
  const unrecordedIds = new Set(automatic.filter(shelf => !explicit.has(shelf.id)).map(shelf => shelf.id));
  return candidates.filter(shelf => !unrecordedIds.has(shelf.id) ||
    !retained.some(other => polygonsOverlap(shelf.corners, other.corners)));
}
