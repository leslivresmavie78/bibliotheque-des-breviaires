export function createAnalytics({endpoint='',storage,request,navigator={},now=Date.now}={}) {
 const off=Object.freeze({enabled:false,pref:()=>'',choose:()=>{},page:()=>{},nav:()=>{},book:()=>{},search:()=>{},quiz:()=>{}});
 let url; try {url=new URL(endpoint)} catch {return off}
 if(url.href!=='https://reception-anonyme-biblio.basicmyrtle2.chatgpt.site/collect'||!storage||typeof request!=='function'||navigator.globalPrivacyControl===true)return off;
 const key='breviaires-mesure-audience-v3',priorKey='breviaires-mesure-audience-v2',oldKey='breviaires-mesure-audience-v1',lifetime=180*864e5;
 let pageAttempted=false;
 function read(k){try{const e=JSON.parse(storage.getItem(k)||'null');if(e&&e.until>now()&&['yes','no'].includes(e.choice))return e.choice}catch{}return ''}
 // Existing refusals are honored; prior GoatCounter acceptance is not reused.
 function pref(){if(navigator.globalPrivacyControl===true)return 'no';return read(key)||(read(priorKey)==='no'||read(oldKey)==='no'?'no':'')}
 function choose(choice){
  if(!['yes','no'].includes(choice)||navigator.globalPrivacyControl===true)return;
  try{const until=now()+lifetime;storage.setItem(key,JSON.stringify({choice,until}));storage.setItem(priorKey,JSON.stringify({choice,until}));storage.setItem(oldKey,JSON.stringify({choice:'no',until}))}catch{}
  if(choice==='yes')page();
 }
 function send(kind,item){
  if(pref()!=='yes')return null;
  try{
   return Promise.resolve(request(url.href,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',keepalive:true,referrerPolicy:'no-referrer',redirect:'error',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({kind,item})})).then(r=>r?.status===204).catch(()=>false)
  }catch{return null}
 }
 function page(){if(pageAttempted||pref()!=='yes')return;const attempt=send('visit','');if(attempt)pageAttempted=true;return attempt}
 const idOf=b=>/^(?:[1-9][0-9]{0,13}|public-97[89][0-9]{10})$/.test(String(b?.id??''))?String(b.id):'';
 function nav(section){if(['catalogue','actualites','club','permanences','liste'].includes(section))return send('nav',section)}
 function book(record){const id=idOf(record);if(id)return send('book',id)}
 function search(query,records){
  if(pref()!=='yes'||typeof query!=='string'||query.length>250||!Array.isArray(records))return;
  const norm=s=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const isbn=s=>String(s??'').replace(/[\s-]/g,'').toUpperCase();
  const i=isbn(query),n=norm(query),useISBN=/^(?:97[89]\d{10}|\d{9}[0-9X])$/.test(i);let match;if(!n)return;
  for(const b of records){if(useISBN?isbn(b.isbn)!==i:norm(b.title)!==n)continue;if(match)return;match=b}
  const id=idOf(match);if(id)return send('search',id);
 }
 function quiz(phase,month){if(['start','complete'].includes(phase)&&typeof month==='string'&&/^20[0-9]{2}-(?:0[1-9]|1[0-2])$/.test(month))return send('nav','quiz-'+phase+':'+month)}
 return {enabled:true,pref,choose,page,nav,book,search,quiz};
}
