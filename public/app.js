const ROWS=['W','V','U','T','S','R','Q','P','N','M','L','K','J','H','G','F','E','D','C','B','A'];
const NUMS=Array.from({length:26},(_,i)=>i+1);          // 1..26 per row; 1-13 left group, 14-26 right group
const TOTAL=ROWS.length*NUMS.length;
let titles={d1:'اليوم الأول',d2:'اليوم الثاني'};
let maxSeats=6, day='d1', isAdmin=false, adminMode=false, adminName='';
let taken={d1:{},d2:{}};          // public: seat -> 'X' | 'ADM'. admin: seat -> booking ref
let bookings=[];
let selected=new Set(), focusSeat=null;
const $=id=>document.getElementById(id);
const seatEls={};
const sortSeats=a=>[...a].sort((x,y)=>ROWS.indexOf(x[0])-ROWS.indexOf(y[0])||parseInt(x.slice(1))-parseInt(y.slice(1)));
const sectionOf=n=>n<=7?'الجناح الأيسر':n<=19?'الوسط':'الجناح الأيمن';
const partOf=id=>sectionOf(parseInt(id.slice(1)));

async function api(path,opts){
  const r=await fetch('/api/'+path,{credentials:'same-origin',...opts,headers:{'content-type':'application/json'},body:opts&&opts.body?JSON.stringify(opts.body):undefined});
  let data=null;try{data=await r.json();}catch(e){}
  return {status:r.status,data:data||{}};
}

/* ---------- grid ---------- */
function buildGrid(){
  const g=$('grid');
  // Row letter shown twice inside the aisle box, as on the printed sketch.
  const aisleLabel=t=>{const l=document.createElement('div');l.className='rl al';for(let k=0;k<2;k++){const s=document.createElement('span');s.textContent=t;l.appendChild(s);}return l;};
  ROWS.forEach(r=>{
    NUMS.forEach((n,i)=>{
      if(i===7||i===19)g.appendChild(aisleLabel(r));      // aisles: left wing | centre | right wing
      const id=r+n,b=document.createElement('button');
      b.type='button';b.className='seat';b.textContent=n;
      b.setAttribute('aria-label','مقعد '+id);
      b.addEventListener('click',()=>toggle(id));
      seatEls[id]=b;g.appendChild(b);
    });
  });
}

function paint(){
  const t=taken[day]||{};
  for(const id in seatEls){
    const el=seatEls[id],ref=t[id],isT=!!ref;
    el.disabled=isT&&!adminMode;
    el.classList.toggle('sel',selected.has(id)&&(adminMode||!isT));
    el.classList.toggle('adm',isT&&String(ref).startsWith('ADM'));
    el.classList.toggle('focus',adminMode&&focusSeat===id);
    el.setAttribute('aria-pressed',String(selected.has(id)));
  }
  if(!adminMode)[...selected].forEach(id=>{if(t[id])selected.delete(id);});
  $('s-count').textContent=selected.size;
  $('s-day').textContent=titles[day];
  $('go').disabled=selected.size===0;
  $('a-count').textContent=selected.size;
  ['a-block','a-free','a-clear'].forEach(i=>$(i).disabled=selected.size===0);
  document.body.classList.toggle('adminmode',adminMode);
  $('admin').hidden=!adminMode;
  $('lg-adm').hidden=!adminMode;
  $('modebar').hidden=!isAdmin;
  $('admin-link').parentElement.hidden=isAdmin;
  $('m-user').className='btn small'+(adminMode?' ghost':'');
  $('m-admin').className='btn small'+(adminMode?'':' ghost');
  renderKpis();renderDays();
}
function renderKpis(){
  const booked=Object.keys(taken[day]||{}).length,free=TOTAL-booked;
  const k=$('kpis');k.textContent='';
  const rows=adminMode?[['المقاعد الكلية',TOTAL],['المتاحة',free],['المحجوزة',booked],['المحددة الآن',selected.size]]:[['المتاحة',free],['المحجوزة',booked]];
  rows.forEach(([l,v])=>{const d=document.createElement('div');d.className='kpi';const sp=document.createElement('span');sp.textContent=l;const b=document.createElement('b');b.textContent=v;d.append(sp,b);k.appendChild(d);});
}
function renderDays(){
  const box=$('days');box.textContent='';
  ['d1','d2'].forEach(k=>{
    const b=document.createElement('button');b.type='button';b.className='day';
    b.setAttribute('aria-pressed',String(day===k));
    b.append(document.createTextNode(titles[k]));
    const sm=document.createElement('small');sm.textContent='المتاح: '+(TOTAL-Object.keys(taken[k]||{}).length)+' مقعد';b.appendChild(sm);
    b.addEventListener('click',()=>{day=k;selected.clear();focusSeat=null;paint();renderAdmin();});
    box.appendChild(b);
  });
}
function notice(msg){const n=$('notice');n.hidden=false;n.textContent=msg;clearTimeout(notice.t);notice.t=setTimeout(()=>{n.hidden=true;},4000);}

function toggle(id){
  const ref=(taken[day]||{})[id];
  if(adminMode){
    selected.has(id)?selected.delete(id):selected.add(id);
    focusSeat=ref?id:null;showDetail(id);paint();return;
  }
  if(ref)return;
  if(!selected.has(id)&&selected.size>=maxSeats){notice('الحد الأقصى '+maxSeats+' مقاعد في الحجز الواحد.');return;}
  selected.has(id)?selected.delete(id):selected.add(id);
  paint();
}
function showDetail(id){
  const d=$('detail');d.textContent='';
  const ref=(taken[day]||{})[id];
  if(!ref){d.textContent='المقعد '+id+' متاح.';return;}
  if(String(ref).startsWith('ADM')){d.textContent='المقعد '+id+' محجوز يدويًا من المشرفة.';return;}
  const b=bookings.find(x=>x.ref===ref);
  if(!b){d.textContent='المقعد '+id+' محجوز برقم '+ref+'.';return;}
  [['المقعد',id],['رقم الحجز',b.ref],['الاسم',b.name],['الجوال',b.phone],['الطالبة',b.student||'غير مذكور'],['كل مقاعد الحجز',(b.seats||[]).join('، ')]].forEach(([k,v],i)=>{
    const sp=document.createElement('span');const bb=document.createElement('b');bb.textContent=k+': ';sp.append(bb,document.createTextNode(v+(i<5?'   ':'')));d.appendChild(sp);
  });
}

/* ---------- booking ---------- */
$('go').addEventListener('click',()=>{
  $('m-day').textContent=titles[day];
  $('m-seats').textContent=sortSeats(selected).join('، ');
  $('f-err').textContent='';
  $('ov-form').classList.add('open');$('f-name').focus();
});
$('x-form').addEventListener('click',()=>$('ov-form').classList.remove('open'));
const closeTicket=()=>$('ov-ticket').classList.remove('open');
$('x-ticket').addEventListener('click',closeTicket);$('t-done').addEventListener('click',closeTicket);

const ERR={bad_name:'اكتبي الاسم.',bad_phone:'رقم الجوال غير صحيح. اكتبيه بصيغة 05xxxxxxxx.',too_many:'تجاوزتِ الحد الأقصى للمقاعد.',bad_seats:'اختيار المقاعد غير صحيح.',server_error:'تعذّر الحفظ الآن. أعيدي المحاولة بعد قليل.'};
$('confirm').addEventListener('click',async()=>{
  const err=$('f-err'),btn=$('confirm');
  const name=$('f-name').value.trim(),student=$('f-student').value.trim(),phone=$('f-phone').value.trim();
  if(!name){err.textContent=ERR.bad_name;return;}
  btn.disabled=true;err.textContent='';
  const seats=sortSeats(selected),dk=day;
  try{
    const r=await api('book',{method:'POST',body:{day:dk,seats,name,phone,student}});
    if(r.status===409){
      (r.data.seats||[]).forEach(s=>selected.delete(s));
      err.textContent='المقعد '+(r.data.seats||[]).join('، ')+' حُجز للتو. اختاري مقاعد أخرى من الخريطة.';
      await refresh();btn.disabled=false;return;
    }
    if(!r.data||!r.data.ok){const d=r.data||{};err.textContent=(ERR[d.error]||ERR.server_error)+(d.code?' (رمز: '+d.code+')':'');btn.disabled=false;return;}
    showTicket(r.data);
    $('ov-form').classList.remove('open');$('ov-ticket').classList.add('open');
    selected.clear();['f-name','f-phone','f-student'].forEach(i=>$(i).value='');
    await refresh();
  }catch(e){err.textContent='تعذّر الاتصال. تحقق من الإنترنت وأعيدي المحاولة.';}
  btn.disabled=false;
});
function showTicket(b){
  $('t-ref').textContent=b.ref;
  const d=$('t-details');d.textContent='';
  const when=new Date(b.ts).toLocaleString('ar-SA',{dateStyle:'medium',timeStyle:'short'});
  const dl=document.createElement('dl');dl.className='kv';
  [['اسم الحاجزة',b.name],['اسم الطالبة / المستفيدة',b.student||'غير مذكور'],['يوم الحفل',titles[b.day]],['وقت الحجز',when],['عدد المقاعد المحجوزة',String(b.seats.length)]].forEach(([k,v])=>{
    const dt=document.createElement('dt');dt.textContent=k;const dd=document.createElement('dd');dd.textContent=v;dl.append(dt,dd);
  });
  d.appendChild(dl);
  const list=document.createElement('div');list.className='seatlist';
  sortSeats(b.seats).forEach(id=>{
    const n=parseInt(id.slice(1)),card=document.createElement('div');card.className='seatcard';
    [['الصف',id[0]],['الجزء',sectionOf(n)],['المقعد',String(n)]].forEach(([k,v])=>{
      const sp=document.createElement('span');const bb=document.createElement('b');bb.textContent=k;sp.append(bb,document.createTextNode(v));card.appendChild(sp);
    });
    list.appendChild(card);
  });
  d.appendChild(list);
}

/* ---------- admin ---------- */
function renderAdmin(){
  if(!isAdmin||!adminMode)return;
  $('admin-name').textContent=adminName?'مسجّلة الدخول: '+adminName:'';
  if(document.activeElement!==$('ev1'))$('ev1').value=titles.d1;
  if(document.activeElement!==$('ev2'))$('ev2').value=titles.d2;
  if(document.activeElement!==$('max-seats'))$('max-seats').value=maxSeats;
  $('stats').textContent='';
  ['d1','d2'].forEach(k=>{const s=document.createElement('span');s.textContent=titles[k]+': '+Object.keys(taken[k]).length+' من '+TOTAL+' محجوز';$('stats').appendChild(s);});
  const body=$('bk-body');body.textContent='';
  $('bk-empty').hidden=bookings.length>0;
  bookings.forEach(b=>{
    const tr=document.createElement('tr');
    [b.ref,titles[b.day]||b.day,b.name,b.phone,b.student||'-',(b.seats||[]).join('، ')].forEach(v=>{const td=document.createElement('td');td.textContent=v;tr.appendChild(td);});
    const td=document.createElement('td');
    const live=(b.seats||[]).some(s=>(taken[b.day]||{})[s]===b.ref);
    if(live){
      const x=document.createElement('button');x.type='button';x.className='btn ghost small';x.textContent='إلغاء الحجز';
      x.addEventListener('click',()=>cancel(b,x));td.appendChild(x);
    }else td.textContent='ملغي';
    tr.appendChild(td);body.appendChild(tr);
  });
}
async function cancel(b,btn){
  if(btn.dataset.sure!=='1'){btn.dataset.sure='1';btn.textContent='اضغطي للتأكيد';return;}
  btn.disabled=true;
  const r=await api('admin/cancel',{method:'POST',body:{ref:b.ref}});
  if(!r.data.ok){btn.disabled=false;btn.textContent='تعذّر الإلغاء';return;}
  await refresh();
}
$('save-ev').addEventListener('click',async()=>{
  const r=await api('admin/settings',{method:'POST',body:{d1:$('ev1').value,d2:$('ev2').value,max:$('max-seats').value}});
  notice(r.data.ok?'تم حفظ الإعدادات.':'تعذّر الحفظ.');await refresh();
});
function setMode(a){adminMode=a&&isAdmin;selected.clear();focusSeat=null;history.replaceState(null,'',adminMode?'#admin':location.pathname);paint();renderAdmin();refresh();}
$('m-user').addEventListener('click',()=>setMode(false));
$('m-admin').addEventListener('click',()=>setMode(true));
$('a-clear').addEventListener('click',()=>{selected.clear();focusSeat=null;paint();});
$('a-block').addEventListener('click',async()=>{
  await api('admin/block',{method:'POST',body:{day,seats:[...selected]}});selected.clear();await refresh();
});
$('a-free').addEventListener('click',async()=>{
  await api('admin/free',{method:'POST',body:{day,seats:[...selected]}});selected.clear();focusSeat=null;$('detail').textContent='تم تحرير المقاعد المحددة.';await refresh();
});

/* login */
function openLogin(){$('l-err').textContent='';$('l-pw').value='';$('ov-login').classList.add('open');$('l-pw').focus();}
$('admin-link').addEventListener('click',e=>{e.preventDefault();openLogin();});
$('x-login').addEventListener('click',()=>$('ov-login').classList.remove('open'));
async function doLogin(){
  const err=$('l-err');err.textContent='';
  let r;
  try{r=await api('admin/login',{method:'POST',body:{password:$('l-pw').value}});}
  catch(e){err.textContent='تعذّر الاتصال بالخادم. تحقق من الإنترنت.';return;}
  if(r.data.ok){$('ov-login').classList.remove('open');isAdmin=true;setMode(true);return;}
  err.textContent=
    r.status===401?'كلمة المرور غير صحيحة.':
    r.status===429?'محاولات كثيرة. انتظري ١٥ دقيقة.':
    r.data.error==='not_configured'?'لم يُضبط ADMIN_PASSWORD على الخادم بعد (٨ أحرف فأكثر). أضيفيه في Netlify ثم أعيدي النشر.':
    'خطأ في الخادم أو في إعداداته (رمز '+r.status+'). راجعي متغيرات البيئة وسجلات الدالة في Netlify.';
}
$('l-go').addEventListener('click',doLogin);
$('l-pw').addEventListener('keydown',e=>{if(e.key==='Enter')doLogin();});
$('m-out').addEventListener('click',async()=>{await api('admin/logout',{method:'POST'});isAdmin=false;adminMode=false;bookings=[];history.replaceState(null,'',location.pathname);await refresh();});

/* reports (client-side CSV from admin data) */
const csvCell=v=>{let t=String(v==null?'':v);if(/^[=+\-@\t\r]/.test(t))t="'"+t;return '"'+t.replace(/"/g,'""')+'"';};
function saveCsv(name,rows){
  const blob=new Blob(['\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);$('rp-msg').textContent='تم تجهيز الملف.';
}
$('rp-bookings').addEventListener('click',()=>{
  if(!isAdmin)return;
  const rows=[['رقم الحجز','يوم الحفل','اسم الحاجزة','الجوال','اسم الطالبة','الصف','الجزء','المقعد','وقت الحجز','الحالة']];
  [...bookings].sort((a,b)=>a.ts-b.ts).forEach(b=>sortSeats(b.seats).forEach(id=>{
    rows.push([b.ref,titles[b.day]||b.day,b.name,b.phone,b.student||'',id[0],partOf(id),id.slice(1),new Date(b.ts).toLocaleString('ar-SA'),(taken[b.day]||{})[id]===b.ref?'نشط':'ملغي']);
  }));
  ['d1','d2'].forEach(k=>Object.entries(taken[k]).forEach(([id,ref])=>{if(String(ref).startsWith('ADM'))rows.push([ref,titles[k],'حجز يدوي من المشرفة','','',id[0],partOf(id),id.slice(1),'','نشط']);}));
  saveCsv('omniyat-bookings-report-'+new Date().toISOString().slice(0,10)+'.csv',rows);
});
$('rp-seats').addEventListener('click',()=>{
  if(!isAdmin)return;
  const rows=[['يوم الحفل','الصف','الجزء','المقعد','الحالة','رقم الحجز']];
  ROWS.forEach(r=>NUMS.forEach(n=>{const id=r+n,ref=(taken[day]||{})[id];rows.push([titles[day],r,partOf(id),n,ref?(String(ref).startsWith('ADM')?'محجوز يدويًا':'محجوز'):'متاح',ref||'']);}));
  saveCsv('omniyat-seats-report-'+new Date().toISOString().slice(0,10)+'.csv',rows);
});

/* ---------- sync ---------- */
let busy=false;
async function refresh(){
  if(busy)return;busy=true;
  try{
    const r=await api('state');
    if(r.status===200){
      titles=r.data.titles;maxSeats=r.data.max;taken=r.data.taken;
      const was=isAdmin;isAdmin=!!r.data.admin;adminName=isAdmin?(r.data.adminName||''):'';
      if(isAdmin){
        const a=await api('admin/bookings');
        if(a.status===200){bookings=a.data.bookings;taken=a.data.taken;}
      }
      if(was&&!isAdmin){adminMode=false;}
      $('notice').classList.remove('offline');
    }
  }catch(e){}
  busy=false;paint();renderAdmin();
}
buildGrid();
{const sc=$('chart-scroll');sc.scrollLeft=Math.max(0,(sc.scrollWidth-sc.clientWidth)/2);}
refresh().then(()=>{if(location.hash==='#admin'){if(isAdmin)setMode(true);else openLogin();}});
setInterval(()=>{if(!document.hidden)refresh();},3000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
