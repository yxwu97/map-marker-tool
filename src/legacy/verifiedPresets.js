import { shelfGeometry } from '../shared/annotations/geometry.js';

// Verified bounds for zcqtsg2026001014.stcmx at its default payload offset.
export function applyVerifiedShelfBounds(shelves,mapKey,{offsetDelta,originX,originY,resX,resY}){
  if(mapKey!=='shelf-review-v1/3458895/1009639961' || offsetDelta!==0)return;

  function abovePillar([bottomLeft,topLeft,topRight,bottomRight],y){
    const atY=([x0,y0],[x1,y1])=>[x0+(x1-x0)*(y-y0)/(y1-y0),y];
    return [atY(bottomLeft,topLeft),topLeft,topRight,atY(bottomRight,topRight)];
  }

  // World metres in the original corner order (P1 bottom-left, then clockwise).
  // A–D are from 淄川区图书馆少年人1-12（4-7列）架顶点.csv, racks 8, 7, 6, 5, 4.
  // E uses adult racks 32/33 for the sides and clips before the first pillar row.
  const bounds={
    S073:[[-8,-49.11],[-7.95,-45.48],[-7.52,-45.45],[-7.56,-49.10]],
    S113:[[-6.60,-49.15],[-6.56,-45.47],[-6.05,-45.46],[-6.10,-49.15]],
    S058:[[-5.20,-49.14],[-5.10,-45.50],[-4.71,-45.50],[-4.70,-49.15]],
    S057:[[-3.74,-49.15],[-3.71,-45.50],[-3.31,-45.51],[-3.32,-49.16]],
    S077:[[-2.30,-49.21],[-2.29,-45.51],[-1.83,-45.52],[-1.76,-49.21]],
    S008:abovePillar([[-32.40,6.63],[-32.66,14.83],[-32.16,14.84],[-31.96,6.60]],11.925),
    S009:abovePillar([[-40.26,6.54],[-40.30,14.74],[-39.83,14.74],[-39.82,6.56]],11.875)
  };
  for(const [id,points] of Object.entries(bounds)){
    const corners=points.map(([x,y])=>[(x-originX)/resX,(y-originY)/resY]);
    const geometry={...shelfGeometry(corners,resX,resY),corners,originalCorners:null};
    const shelf=shelves.find(f=>f.id===id);
    if(shelf)Object.assign(shelf,geometry);
    else if(id==='S113')shelves.push({id,group:'成排候选',...geometry});
  }
}

// 诸暨市图书馆.rar / 2楼1-54架顶点.csv. Matched by the four world coordinates
// against the original detections. The source faces use zero-based corner indices below.
export function applyVerifiedShelfNaming(shelves,mapKey,{offsetDelta}){
  if(mapKey!=='shelf-review-v1/1756791/705882688' || offsetDelta!==0)return;
  const groups=[
    {edge:0,start:1,columns:6,ids:['S064']},
    {edge:0,start:1,columns:7,ids:[
      'S006','S009','S013','S015','S018','S020','S023','S028','S030','S032',
      'S042','S044','S046','S048','S050','S052','S054','S056','S058','S060','S062'
    ]},
    {edge:2,start:3,columns:4,ids:[
      'S007','S010','S011','S014','S019','S021','S024','S026','S031','S034',
      'S043','S045','S047','S049','S051','S053','S055','S057','S059','S061','S063','S065'
    ]},
    {edge:2,start:3,columns:5,ids:[
      'S005','S008','S012','S016','S017','S022','S025','S027','S029','S033'
    ]}
  ];
  const byId=new Map(shelves.map(f=>[f.id,f]));
  for(const {edge,start,columns,ids} of groups){
    for(const id of ids){
      const f=byId.get(id);
      if(!f)continue;
      f.naming={edge,start,a:columns,b:columns};
      f.hasVerifiedNaming=true;
    }
  }
}
