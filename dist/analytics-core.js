export function createAnalytics({endpoint='',storage,request,navigator={},now=Date.now}={}) {
 const off=Object.freeze({enabled:false,pref:()=>'',choose:()=>{},page:()=>{},nav:()=>{},book:()=>{},search:()=>{}});
 let url; try {url=new URL(endpoint)} catch {return off}
 if(url.protocol!=='https:' || !/^[a-z0-9][a-z0-9-]*\.goatcounter\.com$/.test(url.hostname) || ['mycode.goatcounter.com','example.goatcounter.com'].includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash || url.pathname!=='/count' || !storage || typeof request!=='function' || navigator.globalPrivacyControl===true) return off;
 const key='breviaires-mesure-audience-v1', lifetime=180*864e5; let counted=false;
 function pref(){try{const e=JSON.parse(storage.getItem(key)||'null');if(e&&e.until>now()&&['yes','no'].includes(e.choice))return e.choice}catch{}return ''}
 function choose(choice){if(!['yes','no'].includes(choice))return;try{storage.setItem(key,JSON.stringify({choice,until:now()+lifetime}))}catch{}if(choice==='yes')page()}
 function send(path,event,title){if(pref()!=='yes')return false;const target=new URL(url.href);target.searchParams.set('p',path);if(event)target.searchParams.set('e','1');if(typeof title==='string'&&title.trim())target.searchParams.set('t',title.trim().slice(0,200));try{Promise.resolve(request(target.href,{method:'GET',mode:'no-cors',credentials:'omit',cache:'no-store',keepalive:true,referrerPolicy:'no-referrer',redirect:'error'})).catch(()=>{})}catch{}return true}
 function page(){if(!counted&&send('/',false))counted=true}
 const idOf=b=>/^[0-9]{1,14}$/.test(String(b?.id ?? ''))?String(b.id):'';
 function nav(section){if(['catalogue','actualites','club','permanences','liste'].includes(section))send('clic-section-'+section,true)}
 function book(record){const id=idOf(record);if(id)send('clic-livre-'+id,true,'Fiche : '+record.title)}
 function search(query,records){if(pref()!=='yes'||typeof query!=='string'||query.length>250||!Array.isArray(records))return;const norm=s=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();const isbn=s=>String(s??'').replace(/[\s-]/g,'').toUpperCase();const i=isbn(query),n=norm(query),useISBN=/^(?:97[89]\d{10}|\d{9}[0-9X])$/.test(i);let match;if(!n)return;for(const b of records){if(useISBN?isbn(b.isbn)!==i:norm(b.title)!==n)continue;if(match)return;match=b}const id=idOf(match);if(id)send('recherche-livre-'+id,true,'Recherche : '+match.title)}
 return {enabled:true,pref,choose,page,nav,book,search};
}
