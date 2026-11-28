;var lbh = 0;(_=>{
	let hc = { '<': '&lt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }, he = x => x.replace(/[<&'"]/g, c => hc[c]) //html chars and escape fn
		, tcs = '<-←xx×/\\×:-÷*O⍟○*⍟[-⌹-]⌹⎕÷⌹[÷⌹]÷⌹OO○77⌈FF⌈ll⌊LL⌊T_⌶II⌶⊥⊤⌶|_⊥TT⊤-|⊣|-⊢=/≠L-≠<=≤<_≤>=≥>_≥==≡=_≡7=≢Z-≢≠_≢vv∨^^∧^~⍲∧~⍲v~⍱∨~⍱^|↑v|↓((⊂cc⊂(_⊆c_⊆⊂_⊆))⊃[|⌷|]⌷A|⍋∆|⍋V|⍒∇|⍒ii⍳i_⍸⍳_⍸ee∊e_⍷∊_⍷' +
			'uu∪UU∪nn∩/-⌿\\-⍀,-⍪rr⍴pp⍴O|⌽○|⌽O-⊖○-⊖O\\⍉○\\⍉::¨""¨~:⍨~"⍨~¨⍨*:⍣*"⍣*¨⍣oo∘o:⍤o"⍤∘¨⍤∘"⍤o¨⍤O:⍥O"⍥○¨⍥○"⍥O¨⍥[\'⍞\']⍞⎕\'⍞[]⎕[:⍠:]⍠⎕:⍠[=⌸=]⌸⎕=⌸[<⌺>]⌺[⋄⌺⋄]⌺⎕⋄⌺*_⍎o⊥⍎∘⊥⍎⍛|⍎oT⍕o-⍕o⊤⍕∘⊤⍕<>⋄^v⋄on⍝o∩⍝∘n⍝->→aa⍺ww⍵VV∇v-∇--¯0~⍬' +
			'AA∆^-∆A_⍙∆_⍙^=⍙[?⍰?]⍰⎕?⍰:V⍢∇"⍢V¨⍢"∇⍢||∥ox¤o×¤∘x¤∘×¤)_⊇_)⊇⊃_⊇V~⍫∇~⍫\'\'`o_⍛∘_⍛'
		, lbs = ['←←\nASSIGN', ' ', '++\nconjugate\nplus', '--\nnegate\nminus', '××\ndirection\ntimes', '÷÷\nreciprocal\ndivide', '**\nexponential\npower', '⍟⍟\nnatural logarithm\nlogarithm',
			'⌹⌹\nmatrix inverse\nmatrix divide', '○○\npi times\ncircular', '!!\nfactorial\nbinomial', '??\nroll\ndeal', ' ', '||\nmagnitude\nresidue',
			'⌈⌈\nceiling\nmaximum', '⌊⌊\nfloor\nminimum', '⊥⊥\ndecode', '⊤⊤\nencode', '⊣⊣\nsame\nleft', '⊢⊢\nsame\nright', ' ', '==\nequal', '≠≠\nunique mask\nnot equal',
			'≤≤\nless than or equal to', '<<\nless than', '>>\ngreater than', '≥≥\ngreater than or equal to', '≡≡\ndepth\nmatch', '≢≢\ntally\nnot match', ' ', '∨∨\ngreatest common divisor/or',
			'∧∧\nlowest common multiple/and', '⍲⍲\nnand', '⍱⍱\nnor', ' ', '↑↑\nmix\ntake', '↓↓\nsplit\ndrop', '⊂⊂\nenclose\npartioned enclose', '⊃⊃\nfirst\npick', '⊆⊆\nnest\npartition', '⌷⌷\nmaterialise\nindex', '⍋⍋\ngrade up\ngrades up',
			'⍒⍒\ngrade down\ngrades down', ' ', '⍳⍳\nindices\nindices of', '⍸⍸\nwhere\ninterval index', '∊∊\nenlist\nmember of', '⍷⍷\nfind', '∪∪\nunique\nunion', '∩∩\nintersection', '~~\nnot\nwithout', ' ',
			'//\nreplicate\nReduce', '\\\\\n\expand\nScan', '⌿⌿\nreplicate first\nReduce First', '⍀⍀\nexpand first\nScan First', ' ', ',,\nravel\ncatenate/laminate',
			'⍪⍪\ntable\ncatenate first/laminate', '⍴⍴\nshape\nreshape', '⌽⌽\nreverse\nrotate', '⊖⊖\nreverse first\nrotate first',
			'⍉⍉\ntranspose\nreorder axes', ' ', '¨¨\nEach', '⍨⍨\nConstant\nSelf\nSwap', '⍣⍣\nRepeat\nUntil', '..\nOuter Product (∘.)\nInner Product',
			'∘∘\nOUTER PRODUCT (∘.)\nBind\nBeside', '⍛⍛\nBehind\n', '⍤⍤\nRank\nAtop', '⍥⍥\nOver', '@@\nAt', ' ', '⍞⍞\nSTDIN\nSTDERR', '⎕⎕\nEVALUATED STDIN\nSTDOUT\nSYSTEM NAME PREFIX', '⍠⍠\nVariant',
			'⌸⌸\nIndex Key\nKey', '⌺⌺\nStencil', '⌶⌶\nI-Beam', '⍎⍎\nexecute', '⍕⍕\nformat', ' ', '⋄⋄\nSTATEMENT SEPARATOR', '⍝⍝\nCOMMENT', '→→\nABORT\nBRANCH', '⍵⍵\nRIGHT ARGUMENT\nRIGHT OPERAND (⍵⍵)', '⍺⍺\nLEFT ARGUMENT\nLEFT OPERAND (⍺⍺)',
			'∇∇\nrecursion\nRecursion (∇∇)', '&&\nSpawn', ' ', '¯¯\nNEGATIVE', '⍬⍬\nEMPTY NUMERIC VECTOR', '∆∆\nIDENTIFIER CHARACTER', '⍙⍙\nIDENTIFIER CHARACTER']
		, bqk = ' =1234567890-qwertyuiop\\asdfghjk∙l;\'zxcvbnm,./`[]+!@#$%^&*()_QWERTYUIOP|ASDFGHJKL:"ZXCVBNM<>?~{}'.replace(/∙/g, '')
		, bqv = '`÷¨¯<≤=≥>≠∨∧×?⍵∊⍴~↑↓⍳○*⊢∙⍺⌈⌊_∇∆∘\'⎕⍎⍕∙⊂⊃∩∪⊥⊤|⍝⍀⌿⋄←→⌹⌶⍫⍒⍋⌽⍉⊖⍟⍱⍲!⍰W⍷R⍨YU⍸⍥⍣⊣ASD⍛⍢H⍤⌸⌷≡≢⊆⊇CVB¤∥⍪⍙⍠⌺⍞⍬'.replace(/∙/g, '')
,tc={},bqc={} //tab completions and ` completions
for(let i=0;i<bqk.length;i++)bqc[bqk[i]]=bqv[i]
for(let i=0;i<tcs.length;i+=3)tc[tcs[i]+tcs[i+1]]=tcs[i+2]
for(let i=0;i<tcs.length;i+=3){let k=tcs[i+1]+tcs[i];tc[k]=tc[k]||tcs[i+2]}
lbh='';for(let i=0;i<lbs.length;i++){
  let ks=[]
  for(let j=0;j<tcs.length;j+=3)if(lbs[i][0]===tcs[j+2])ks.push('\nTab: '+tcs[j]+' '+tcs[j+1]+' <tab>')
  for(let j=0;j<bqk.length;j++)if(lbs[i][0]===bqv[j])ks.push('\nPrefix: <prefix> '+bqk[j])
  lbh+='<b title="'+he(lbs[i].slice(1)+(ks.length?'\n'+ks.join(''):''))+'">'+lbs[i][0]+'</b>'
}
let d=document,el=d.createElement('div');el.innerHTML=`<div class=ngn_lb><button type=button class=ngn_handle aria-label="Move the floating keyboard (drag, or use the arrow keys)"></button>${lbh}<button type=button class=ngn_mode aria-label="Float the keyboard over the page" aria-pressed=false></button></div>`
d.getElementById("rightPane").appendChild(el)
let t,ts=[],lb=el.firstChild,bqm=0 //t:textarea or input, lb:language bar, bqm:backquote mode
let pd=x=>x.preventDefault()
let ev=(x,t,f,c)=>x.addEventListener(t,f,c)
// Docked (fixed bar reserving space at the top) or floating (draggable, reserves nothing). Only the layout is persisted.
let kbKey='keyboard',kb={mode:'docked',x:null,y:null}
try{Object.assign(kb,JSON.parse((typeof store!=='undefined'?store.get(kbKey):localStorage.getItem(kbKey))||'{}'))}catch(e){}
let kbSave=_=>{try{let v=JSON.stringify(kb);typeof store!=='undefined'?store.set(kbKey,v):localStorage.setItem(kbKey,v)}catch(e){}}
let floating=_=>kb.mode==='floating'
let clamp=_=>{
  if(!floating())return
  let w=lb.offsetWidth,h=lb.offsetHeight
  kb.x=Math.max(0,Math.min(kb.x??innerWidth-w-16,innerWidth-w))
  kb.y=Math.max(0,Math.min(kb.y??innerHeight-h-72,innerHeight-h))
  lb.style.left=kb.x+'px';lb.style.top=kb.y+'px'
}
let setMode=m=>{
  kb.mode=m;let f=floating(),mb=lb.querySelector('.ngn_mode')
  lb.classList.toggle('ngn_float',f)
  mb.setAttribute('aria-label',f?'Dock the keyboard at the top':'Float the keyboard over the page');mb.setAttribute('aria-pressed',f)
  if(!f){lb.style.left=lb.style.top=''}
  upd();clamp();kbSave()
}
window.lbHeight=_=>floating()?0:lb.clientHeight
ev(lb,'pointerdown',x=>{
  if(x.target.classList.contains('ngn_mode')){pd(x);setMode(floating()?'docked':'floating');t&&t.focus();return}
  if(x.target.classList.contains('ngn_handle')){
    if(!floating())return
    pd(x);let sx=x.clientX-kb.x,sy=x.clientY-kb.y,h=x.target
    h.setPointerCapture(x.pointerId)
    let mv=e=>{kb.x=e.clientX-sx;kb.y=e.clientY-sy;clamp()}
    let up=_=>{h.removeEventListener('pointermove',mv);h.removeEventListener('pointerup',up);h.removeEventListener('pointercancel',up);kbSave()}
    ev(h,'pointermove',mv);ev(h,'pointerup',up);ev(h,'pointercancel',up)
    return
  }
  if(x.target.nodeName==='B'&&t){
    // pointerdown (not mousedown) so touch works too; preventing it keeps focus and the insertion point in the editor.
    let i=t.selectionStart,j=t.selectionEnd,v=t.value,s=x.target.textContent
    if(!t.disabled&&!t.readOnly&&i!=null&&j!=null){t.value=v.slice(0,i)+s+v.slice(j);t.selectionStart=t.selectionEnd=i+s.length;t.dispatchEvent(new Event('input',{bubbles:true}))}
    pd(x);return
  }
})
ev(lb,'mousedown',x=>{if(x.target.nodeName==='B'||x.target.classList.contains('ngn_mode'))pd(x)})
ev(lb,'click',x=>{if(x.detail===0&&x.target.classList.contains('ngn_mode'))setMode(floating()?'docked':'floating')}) // keyboard activation
ev(lb,'keydown',x=>{
  if(!x.target.classList.contains('ngn_handle')||!floating())return
  let s=x.shiftKey?40:10,k={ArrowLeft:[-s,0],ArrowRight:[s,0],ArrowUp:[0,-s],ArrowDown:[0,s]}[x.key]
  if(k){kb.x+=k[0];kb.y+=k[1];clamp();kbSave();pd(x);x.stopPropagation()}
})
let fk=x=>{
  let t=x.target
  if(bqm){let i=t.selectionStart,j=t.selectionEnd,v=t.value,c=bqc[x.key];if(x.which>31){bqm=0;d.body.classList.remove('ngn_bq');log("INS")}
          if(c){t.value=v.slice(0,i)+c+v.slice(j);t.selectionStart=t.selectionEnd=i+1;pd(x);return!1}}
  if (!x.ctrlKey && !x.shiftKey && !x.altKey && !x.metaKey) {
    if ("`½²^º§ùµ°".indexOf(x.key) > -1) {
      bqm=1;d.body.classList.add('ngn_bq');pd(x); // ` or other trigger symbol pressed, wait for next key
    } else if (x.key == "Tab") {
      let i=t.selectionStart,v=t.value,c=tc[v.slice(i-2,i)]
      if(c){t.value=v.slice(0,i-2)+c+v.slice(i);t.selectionStart=t.selectionEnd=i-1;pd(x)}
    } else if (bqm && x.key == "Backspace") {bqm=0;pd(x);d.body.classList.remove('ngn_bq') }
  }
}
let ff=x=>{
  let t0=x.target,nn=t0.nodeName.toLowerCase()
  if(nn!=='textarea'&&(nn!=='input'||t0.type!=='text'&&t0.type!=='search'))return
  t=t0;if(!t.ngn){t.ngn=1;ts.push(t);ev(t,'keydown',fk)}
}
let upd=_=>{
  let h=lbHeight()
  d.body.style.marginTop=h+'px';
  //session.style.height="calc(92vh - 8px - " + lb.clientHeight+'px)';
	rightPane.style.height="calc(100vh - " + h+'px)';
  linkIcon.style.top="calc(0.5em + "+h+'px)';
  $$(".content").forEach(fn=node=>{
    if ((node.id === "learn")&&(node.getAttribute("data-in_notebook") === "yes")) {
      node.style.height="calc(100vh - 2px - " + h+'px)';
    } else {
      node.style.height="calc(100vh - 3em + -1px - " + h+'px)';
    }
  });
  checkPaneWidth(leftPane.clientWidth);
  if(fs){splitPanes.setSizes([0,100])};
}
setMode(kb.mode==='floating'?'floating':'docked');ev(window,'resize',_=>{upd();clamp()})
ev(d,'focus',ff,!0);let ae=d.activeElement;ae&&ff({type:'focus',target:ae})
})();
show=_=>{document.querySelector(".ngn_lb").style.display = ''
          session.style.height="calc(-58px + 100vh)"
          document.querySelector("body").style["margin-top"]="58px"
         }
hide=_=>{document.querySelector(".ngn_lb").style.display = 'none'
         session.style.height="100vh"
         document.querySelector("body").style["margin-top"]="0"
        }
