// Four planar correspondences, image coordinates normalized to [0,1].
module.exports=function project(points,components){
 if(points.length!==4||new Set(points.map(p=>p.ref)).size!==4)throw Error('需要四个不同器件');
 const rows=[];
 for(const {ref,u,v} of points){
   const c=components.find(c=>c.ref===ref);
   if(!c||![c.x,c.y,u,v].every(Number.isFinite)||u<0||u>1||v<0||v>1)throw Error('定位点无效');
   const {x,y}=c;
   rows.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v]);
 }
 for(let i=0;i<8;i++){
   let best=i;
   for(let j=i+1;j<8;j++)if(Math.abs(rows[j][i])>Math.abs(rows[best][i]))best=j;
   [rows[i],rows[best]]=[rows[best],rows[i]];
   const d=rows[i][i];if(Math.abs(d)<1e-8)throw Error('标定点过近或共线，请重新标定');
   rows[i]=rows[i].map(x=>x/d);
   for(let j=0;j<8;j++)if(j!==i){
     const k=rows[j][i];rows[j]=rows[j].map((x,l)=>x-k*rows[i][l]);
   }
 }
 const [a,b,c,d,e,f,g,h]=rows.map(r=>r[8]);
 if(Math.abs(a*(e-f*h)-b*(d-f*g)+c*(d*h-e*g))<1e-12)throw Error('图像标定点退化');
 return ({x,y})=>{
   const z=g*x+h*y+1;
   if(Math.abs(z)<1e-8)throw Error('超出标定范围');
   return {u:(a*x+b*y+c)/z,v:(d*x+e*y+f)/z};
 };
};
