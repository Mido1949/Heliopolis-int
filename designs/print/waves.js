// laminar field: n parallel sine currents
function field(svg,{w,h,y0,n,gap,amp,len,phase=0,color,op=[.15,.9],sw=1.4,skew=0}){
  const NS='http://www.w3.org/2000/svg';
  for(let i=0;i<n;i++){
    const t=i/(n-1), y=y0+i*gap, a=amp*(1-0.35*Math.abs(t-.5)*2), ph=phase+t*skew;
    let d='';
    for(let x=-20;x<=w+20;x+=6){const yy=y+a*Math.sin((x/len)*2*Math.PI+ph)+ (x/w)*(-amp*0.6);d+=(x<0?'M':'L')+x.toFixed(1)+' '+yy.toFixed(2)}
    const p=document.createElementNS(NS,'path');p.setAttribute('d',d);p.setAttribute('fill','none');p.setAttribute('stroke',color);
    const o=op[0]+(op[1]-op[0])*Math.pow(Math.sin(Math.PI*t),1.6);p.setAttribute('stroke-opacity',o.toFixed(3));p.setAttribute('stroke-width',sw);svg.appendChild(p);
  }
}
