'use strict';

const FootballPicks=(()=>{
  const minimum=100, quoteLifetime=20000;
  const MAX_PARLAY_LEGS=8;
  const parlayPrice=legs=>legs.reduce((price,leg)=>price*leg.price,1);
  const gamma='https://gamma-api.polymarket.com/events';
  const booksUrl='https://clob.polymarket.com/books';
  const options=[['home','主胜'],['draw','平局'],['away','客胜']];
  const leagues={
    '700':['epl',{349:'bou',359:'ars',362:'ast',337:'bre',331:'bri',363:'che',388:'cov',384:'cry',368:'eve',370:'ful',306:'hul',373:'ips',357:'lee',364:'liv',382:'mac',360:'mun',361:'new',393:'not',366:'sun',367:'tot'}],
    '740':['lal',{96:'ala',93:'bil',1068:'mad',83:'bar',85:'cel',90:'dep',3751:'elc',88:'esp',2922:'get',1538:'lev',99:'mala',97:'osa',87:'rrc',101:'ray',244:'bet',86:'rea',89:'rso',243:'sev',94:'val',102:'vil'}],
    '730':['sea',{103:'mil',104:'rom',105:'ata',107:'bol',2925:'cag',2572:'com',109:'fio',4057:'fro',3263:'gen',110:'int',111:'juv',112:'laz',113:'lec',4007:'mon',114:'nap',115:'par',3997:'sas',239:'tor',118:'udi',17530:'ven'}],
    '720':['bun',{598:'uni',131:'b04',132:'bay',124:'dor',268:'moe',125:'ein',3841:'aug',122:'koe',127:'hsv',2950:'mai',11420:'lei',126:'fre',3307:['scp','pad'],10388:'elv',133:'s04',7911:'hof',134:'stu',137:'wer'}],
    '710':['fl1',{172:'aja',174:'asm',7868:'ang',6997:'sbr',3236:'hac',2697:'lmf',175:'rcl',166:'lil',273:'lor',167:'lyo',176:'olm',2502:'ogc',6851:'pfc',160:'psg',169:'ren',180:'str',179:'tou',170:'tro'}]
  };
  const easternDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
  const beijingDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
  const beijingTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const quoteTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const pointsFormat=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const points=value=>pointsFormat.format(value/100);
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const shift=(date,offset)=>new Date(Date.parse(date)+offset*86400000).toISOString().slice(0,10);

  function matchSlugs(match){
    const config=leagues[match.league], kickoff=Date.parse(match.kickoff);
    if(!config||!Number.isFinite(kickoff)||!match.timeConfirmed)return [];
    const [league,codes]=config;
    const home=codes[match.homeCrestId],away=codes[match.awayCrestId];
    if(!home||!away)return [];
    const date=easternDay.format(kickoff);
    return [home].flat().flatMap(a=>[away].flat().map(b=>({slug:[league,a,b,date].join('-'),codes:[a,'draw',b]})));
  }

  function array(value){
    if(Array.isArray(value))return value;
    try { const decoded=JSON.parse(value); return Array.isArray(decoded)?decoded:[]; }
    catch { return []; }
  }

  function yesMarket(market){
    if(market?.sportsMarketType!=='moneyline'||!/^[1-9]\d*$/.test(String(market.id)))return null;
    const names=array(market.outcomes), tokens=array(market.clobTokenIds), raw=array(market.outcomePrices);
    const yes=names.indexOf('Yes'), no=names.indexOf('No');
    if(names.length!==2||yes===-1||no===-1||!/^[1-9]\d{1,79}$/.test(String(tokens[yes])))return null;
    const [yesPrice,noPrice]=[raw[yes],raw[no]].map(value=>/^0(?:\.5)?$|^1(?:\.0)?$/.test(String(value))?Number(value):null);
    const payout=market.closed===true&&market.umaResolutionStatus==='resolved'&&
      yesPrice!==null&&noPrice!==null&&yesPrice+noPrice===1?yesPrice:null;
    return {id:String(market.id),token:String(tokens[yes]),open:market.active===true&&market.closed===false&&market.acceptingOrders===true,payout};
  }

  function matchMarket(match,events){
    for(const {slug,codes} of matchSlugs(match)){
      const event=events.get(slug);
      const kickoff=Date.parse(event?.startTime);
      if(!event||!Number.isFinite(kickoff)||Math.abs(kickoff-Date.parse(match.kickoff))>3*3600000)continue;
      const markets=codes.map(code=>yesMarket(event.markets?.find(m=>m?.slug===slug+'-'+code)));
      if(markets.every(Boolean)&&new Set(markets.map(m=>m.id)).size===3)return {slug,markets};
    }
    return null;
  }

  function askPrices(data){
    if(!Array.isArray(data))throw new Error('盘口格式有误');
    return new Map(data.flatMap(book=>{
      const quotes=Array.isArray(book.asks)?book.asks.flatMap(ask=>{
        const price=Number(ask.price), size=Number(ask.size);
        return price>0&&price<1&&size>0?[price]:[];
      }):[];
      return quotes.length?[[String(book.asset_id),Math.min(...quotes)]]:[];
    }));
  }

  async function fetchJson(url,options={}){
    const r=await fetch(url,{...options,signal:AbortSignal.timeout(8500)});
    if(!r.ok)throw new Error('请求失败 '+r.status);
    return r.json();
  }

  function stakeCents(value){
    return /^\d+(?:\.\d{1,2})?$/.test(value)?Math.round(Number(value)*100):null;
  }

  async function submitWager(endpoint,order){
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(order),signal:AbortSignal.timeout(10000)});
    const data=await response.json();
    if(!response.ok&&data?.error)return {status:response.status,error:data.error};
    if(!response.ok||!Number.isSafeInteger(data?.balance)||!data.picks?.[order.orderId])throw Error('回复无法确认');
    return {data};
  }

  async function readFollowDraft({sport,legs},active){
    const nba=sport==='nba',wagerEndpoint='/api/finance/'+sport+'-wagers';
    const sides=nba?options.filter(([side])=>side!=='draw'):options;
    const scheduleEndpoint=nba?'/api/finance/nba/schedule':'/api/finance/football-schedule';
    const {balance}=await fetchJson('/api/finance/prediction-wallet'+(nba?'?sport=nba':''));
    const schedules=new Map(),boards=new Map(),choices=[];
    let expiresAt=Infinity;
    for(const {id,date,league,side} of legs){
      if(!active())return null;
      if(!schedules.has(date))schedules.set(date,await fetchJson(scheduleEndpoint+'?date='+encodeURIComponent(date)));
      const match=schedules.get(date).matches.find(entry=>String(entry.id)===id);
      const kickoff=Date.parse(match?.kickoff);
      if(match?.state!=='scheduled'||!match.timeConfirmed||!(kickoff>Date.now()))return {error:'这笔跟单有场次已开赛或不可用。'};
      if(!active())return null;
      const key=date+':'+league;
      if(!boards.has(key))boards.set(key,await fetchJson(wagerEndpoint+'?'+new URLSearchParams({date,league})));
      const board=boards.get(key),index=sides.findIndex(([value])=>value===side);
      const price=board.available?board.offers?.[id]?.prices[index]:null;
      if(typeof price!=='number'||!(price>0&&price<1))return {error:'这笔跟单暂时没有可用赔率。'};
      expiresAt=Math.min(expiresAt,kickoff,board.quotedAt+25000);
      choices.push({id,date,league,side,price,label:sides[index][1],match:match.home+' 对 '+match.away});
    }
    if(!(expiresAt>Date.now()))return {error:'赔率已过期，请重新核对。'};
    return {balance,wagerEndpoint,choices,expiresAt,price:parlayPrice(choices)};
  }

  function mountFollow(form,onSubmitted){
    const $=id=>form.querySelector('#sportsFollow'+id);
    const title=$('ConfirmTitle'),message=$('Message'),selections=$('Selections'),input=$('Stake');
    const amount=$('Amount'),potential=$('Potential'),commit=$('Commit'),cancel=$('Cancel'),review=$('Review');
    let target,trigger,draft,retryOrder,submitting=false,reviewId=0;

    function update(){
      const stake=stakeCents(input.value);
      const valid=draft&&Number.isSafeInteger(stake)&&stake>=minimum&&stake<=draft.balance;
      commit.hidden=!draft;
      commit.disabled=submitting||!(retryOrder||valid);
      commit.textContent=submitting?'提交中…':retryOrder?'重试同一笔跟单':'确认跟单';
      input.disabled=submitting||Boolean(retryOrder);
      cancel.disabled=submitting||Boolean(retryOrder);
      amount.hidden=potential.hidden=!draft;
      if(draft)potential.textContent=valid?'预计返还 '+points(Math.round(stake/draft.price))+' 币 · 可用 '+points(draft.balance)+' 币':
        '可用 '+points(draft.balance)+' 币 · 最少投入 1 币';
    }

    async function reviewOrder(keepStake=false){
      const id=++reviewId,active=()=>id===reviewId;
      draft=null;
      if(!keepStake)input.value='';
      selections.hidden=review.hidden=true;
      message.textContent='正在核对场次和最新赔率…';
      update();
      const result=await readFollowDraft(target.order,active).catch(()=>({error:'暂时无法核对跟单，请重试。'}));
      if(!active())return;
      if(result.error){
        message.textContent=result.error;
        review.hidden=false;
        return;
      }
      draft=result;
      selections.innerHTML=draft.choices.map(({date,match,label,price})=>
        '<li>'+esc(date)+' · '+esc(match)+' · '+esc(label)+' · '+(1/price).toFixed(2)+' 倍</li>').join('');
      selections.hidden=false;
      input.max=String(draft.balance/100);
      message.textContent=draft.choices.length>1?draft.choices.length+' 场串关 · '+(1/draft.price).toFixed(2)+' 倍':'单场';
      if(keepStake)message.textContent+=' · 赔率已核对，请再次确认。';
      update();
      if(!form.closest('[hidden]')&&(document.activeElement===title||document.activeElement===document.body)){
        form.scrollIntoView({block:'nearest'});
        input.focus({preventScroll:true});
      }
    }

    function open(leader,button){
      if(submitting||retryOrder){
        form.scrollIntoView({block:'nearest'});
        return;
      }
      target=leader;
      trigger=button;
      title.textContent='跟单 · '+leader.name;
      cancel.textContent='取消';
      form.hidden=false;
      title.focus({preventScroll:true});
      form.scrollIntoView({block:'nearest'});
      void reviewOrder();
    }

    input.addEventListener('input',update);
    review.addEventListener('click',()=>void reviewOrder(true));
    cancel.addEventListener('click',()=>{
      reviewId++;
      form.hidden=true;
      trigger?.focus();
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(submitting||!draft||commit.disabled)return;
      if(!retryOrder&&draft.expiresAt<=Date.now()){
        void reviewOrder(true);
        return;
      }
      const legs=draft.choices.map(({match,label,...leg})=>leg);
      const order=retryOrder??{...(legs.length===1?{...legs[0],prematch:true}:{legs}),stake:stakeCents(input.value),orderId:crypto.randomUUID()};
      submitting=true;
      update();
      let submitted=false;
      try{
        const {error}=await submitWager(draft.wagerEndpoint,order);
        retryOrder=null;
        draft=null;
        if(error){
          message.textContent=error;
          review.hidden=false;
        }else{
          message.textContent='跟单已提交，投入 '+points(order.stake)+' 币。';
          cancel.textContent='关闭';
          submitted=true;
        }
      }catch{
        retryOrder=order;
        message.textContent='暂未确认结果，可重试同一笔跟单。';
      }finally{
        submitting=false;
        update();
      }
      if(submitted)onSubmitted();
    });
    return {open};
  }

  async function readMarkets(slugs){
    const batches=[];
    for(let i=0;i<slugs.length;i+=28)batches.push(slugs.slice(i,i+28));
    const chunks=await Promise.all(batches.map(batch=>{
      const params=new URLSearchParams();
      for(const slug of batch)params.append('slug',slug);
      params.set('limit',String(batch.length));
      return fetchJson(gamma+'?'+params);
    }));
    return new Map(chunks.flat().filter(row=>row&&row.slug).map(row=>[row.slug,row]));
  }

  async function readQuotes(tokens){
    if(!tokens.length)return new Map();
    return askPrices(await fetchJson(booksUrl,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(tokens.map(token_id=>({token_id})))}));
  }

  function settleWallet(wallet,events){
    let changed=false;
    for(const pick of Object.values(wallet.picks)){
      if(pick.legs||pick.payout!==null)continue;
      const event=events.get(pick.slug);
      const market=yesMarket(event?.markets?.find(row=>String(row.id)===pick.market));
      if(!market||market.payout===null||market.token!==pick.token)continue;
      pick.payout=Math.round(pick.stake*market.payout/pick.price);
      wallet.balance+=pick.payout;
      changed=true;
    }
    return changed;
  }

  function mount(panel,sport='football'){
    const nba=sport==='nba';
    const sides=nba?options.filter(([side])=>side!=='draw'):options;
    const wagerEndpoint='/api/finance/'+sport+'-wagers';
    const walletEndpoint='/api/finance/prediction-wallet'+(nba?'?sport=nba':'');
    const scheduleEndpoint=nba?'/api/finance/nba/schedule':'/api/finance/football-schedule';
    const $=id=>panel.querySelector('#'+(nba?id.replace(/^footballPick/,'nbaPick'):id));
    const dayInput=$('footballPickDate'), leagueTabs=$('footballPickLeagues'), status=$('footballPickStatus');
    const rows=$('footballPickRows'), history=$('footballPickHistory'), balance=$('footballPickBalance');
    const message=$('footballPickMessage'), confirm=$('footballPickConfirm');
    let wallet,verified=null,shownCards='',shownHistory='',shownLegs='';
    let league='all',date=beijingDay.format(Date.now()),revision=0,inFlight,metadata=null,schedule=null,quotes=new Map(),quotedAt=0,choice=null;
    let submitting=false,retryOrder=null,walletRevision=0,walletError=false,orderFilter='all',visibleOrders=20;
    const wagerInput=$('footballPickStake'), payout=$('footballPickPotential');
    const orders=$('footballPickRecords'),orderFilters=$('footballPickOrderFilters');
    const commit=$('footballPickCommit'),modes=$('footballPickModes'),parlayList=$('footballPickParlayLegs');
    const jump=$('footballPickParlayJump');
    const selections=new Map();
    let parlayMode=false;
    const pickLeagues=new Set(Array.from(leagueTabs?.querySelectorAll('[data-pick-league]')??[],button=>button.dataset.pickLeague));
    const selectedMatches=matches=>matches.filter(match=>nba||
      pickLeagues.has(match.league)&&(league==='all'||match.league===league));
    const orderTime=new Intl.DateTimeFormat('zh-CN',{
      timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    });
    const verifiedPrice=(id,index)=>Date.now()-(verified?.quotedAt??0)<25000?verified.offers[id]?.prices[index]:null;

    const parlayQuoted=()=>choice?.price>0&&[...selections.values()].every(leg=>leg.kickoff>Date.now());

    function canSubmit(stake){
      return choice&&Number.isSafeInteger(stake)&&stake>=minimum&&stake<=wallet?.balance&&
        (!choice.legs||(choice.legs.length>=2&&parlayQuoted()));
    }

    function updatePayout(){
      const stake=stakeCents(wagerInput.value),valid=canSubmit(stake);
      commit.disabled=submitting||!(retryOrder||valid);
      commit.textContent=submitting?'提交中…':retryOrder?'重试提交':parlayMode?'确认串关':'确认竞猜';
      wagerInput.disabled=submitting||Boolean(retryOrder);
      $('footballPickCancel').disabled=submitting;
      payout.textContent=valid?(parlayMode?'全部猜中':'猜中')+'预计返还 '+points(Math.round(stake/choice.price))+' 币':
        parlayMode&&selections.size<2?'至少选两场不同比赛':
        parlayMode&&!parlayQuoted()?'部分场次暂无可用赔率，请调整选项':
        '输入 1 至 '+points(wallet?.balance??0)+' 竞猜币';
    }

    function clearChoice(){
      choice=null;
      retryOrder=null;
      selections.clear();
      confirm.hidden=true;
    }

    function renderParlay(){
      if(!parlayMode)return;
      const legs=[...selections.values()];
      jump.hidden=!legs.length;
      jump.textContent='查看串关（'+legs.length+' 场）';
      if(!legs.length)return;
      const multiplier=parlayQuoted()?' · '+(1/choice.price).toFixed(2)+' 倍':'';
      $('footballPickConfirmText').textContent=legs.length>=2?legs.length+' 串 1'+multiplier:'已选择 1 场';
      const markup=legs.map(leg=>`<li><span><small>${esc(leg.date)}</small> ${esc(leg.match)} · ${esc(leg.label)} ·
        ${leg.price?(1/leg.price).toFixed(2)+' 倍':'暂无赔率'}</span>
        <button type="button" class="board-refresh" data-remove-leg="${esc(leg.id)}" aria-label="移除 ${esc(leg.match)}"${submitting||retryOrder?' disabled':''}>移除</button></li>`).join('');
      if(shownLegs!==markup){parlayList.innerHTML=markup;shownLegs=markup;}
    }

    function updateParlay(){
      if(!selections.size){clearChoice();return;}
      const legs=[...selections.values()].map(({match,label,kickoff,...leg})=>leg);
      const price=[...selections.values()].every(leg=>leg.price>0&&leg.kickoff>Date.now())?parlayPrice(legs):null;
      if(!choice)wagerInput.value=String(Math.min(wallet.balance/100,100));
      wagerInput.max=String(wallet.balance/100);
      choice={legs,price,orderId:crypto.randomUUID()};
      confirm.hidden=false;
      updatePayout();
    }

    function selectSingle({id,date,league,side,price,match,label},amount){
      retryOrder=null;
      choice={id,date,league,side,price,orderId:crypto.randomUUID()};
      $('footballPickConfirmText').textContent=match+' · '+label+' · '+(1/price).toFixed(2)+' 倍';
      wagerInput.max=String(wallet.balance/100);
      wagerInput.value=amount;
      message.textContent='';
      confirm.hidden=false;
      updatePayout();
    }

    function focusConfirmation(){
      confirm.scrollIntoView({block:'nearest'});
      wagerInput.focus({preventScroll:true});
    }

    function setWagerMode(mode){
      clearChoice();
      parlayMode=mode;
      parlayList.hidden=!mode;
      for(const option of modes.querySelectorAll('button[data-wager-mode]')){
        option.setAttribute('aria-pressed',String((option.dataset.wagerMode==='parlay')===mode));
      }
    }

    async function reviewParlayPrices(){
      const snapshot=[...selections.values()];
      const quotes=new Map();
      await Promise.all(snapshot.map(async leg=>{
        const key=leg.date+':'+leg.league;
        if(!quotes.has(key))quotes.set(key,fetchJson(wagerEndpoint+'?'+new URLSearchParams({date:leg.date,league:leg.league})).catch(()=>null));
        const board=await quotes.get(key);
        if(selections.get(leg.id)!==leg||retryOrder)return;
        leg.price=board?.offers[leg.id]?.prices[sides.findIndex(([side])=>side===leg.side)]??null;
      }));
      if(parlayMode&&!retryOrder&&selections.size){updateParlay();render();}
    }

    async function fetchLegacy(){
      try{
        const {user}=await fetchJson('/api/finance/auth/me');
        const previous=JSON.parse(localStorage.getItem('astra-football-picks:'+user.id));
        const entries=Object.values(previous?.picks??{}).slice(-20).reverse();
        if(!entries.length)return;
        $('footballPickLegacyHistory').innerHTML=entries.map(pick=>
          `<li>${esc(pick.match)} · ${esc(options.find(([side])=>side===pick.side)?.[1])} · ${esc(pick.date)}</li>`).join('');
        $('footballPickLegacy').hidden=false;
      }catch{}
    }
    let loadedLegacy=false;

    function dateControls(){
      const today=beijingDay.format(Date.now());
      dayInput.min=shift(today,-30);dayInput.max=shift(today,90);
      dayInput.value=date;
      $('footballPickPrevious').disabled=date<=dayInput.min;
      $('footballPickNext').disabled=date>=dayInput.max;
    }

    function render(){
      balance.textContent=wallet?points(wallet.balance)+' 币':'—';
      if(jump)jump.hidden=!parlayMode||!selections.size;
      const day=schedule?.date===date?schedule.data:null;
      const names=new Map(day?.leagues.map(item=>[item.id,item.name])||[]);
      const matches=selectedMatches(day?.matches??[]);
      const fresh=Date.now()-quotedAt<=quoteLifetime;
      const events=metadata?.date===date?metadata.events:new Map();
      const counts=new Map();
      for(const [id,pick] of Object.entries(wallet?.picks??{})){
        for(const leg of pick.legs??[pick]){
          const matchId=leg.matchId??id;
          counts.set(matchId,(counts.get(matchId)??0)+1);
        }
      }
      const markup=matches.map(match=>{
        const market=nba?null:matchMarket(match,events);
        const offer=verified?.offers?.[match.id];
        const orderCount=counts.get(String(match.id))??0;
        const detail=match.timeConfirmed?beijingTime.format(new Date(match.kickoff)):'时间待定';
        const playable=!['final','canceled','abandoned'].includes(match.state);
        const buttons=sides.map(([side,label],index)=>{
          const item=market?.markets[index],trusted=verifiedPrice(match.id,index);
          const price=trusted??(item?.open&&fresh?quotes.get(item.token):null);
          const selected=parlayMode&&selections.get(String(match.id))?.side===side;
          const beforeKickoff=match.state==='scheduled'&&match.timeConfirmed&&Date.parse(match.kickoff)>Date.now();
          const selectable=!submitting&&(!parlayMode||!retryOrder)&&wallet&&wallet.balance>=minimum&&
            (selected||playable&&trusted&&(!parlayMode||beforeKickoff));
          return `<button type="button" data-pick-match="${esc(match.id)}" data-pick-side="${side}"
            ${parlayMode?'aria-pressed="'+Boolean(selected)+'"':''} ${selectable?'':'disabled'}>
            <span>${label}</span><strong>${price?(1/price).toFixed(2)+' 倍':'—'}</strong></button>`;
        }).join('');
        const note=[orderCount?'已投 '+orderCount+' 笔':'',!playable?'已停止竞猜':!market&&!offer?'暂无对应盘口':'']
          .filter(Boolean).join(' · ');
        const crest=id=>nba&&Number.isInteger(id)&&id>=1&&id<=30?
          `<img class="football-crest" src="/api/finance/nba-crests/${id}" alt="" width="20" height="20" loading="lazy">`:'';
        return `<article class="football-pick-card"><p class="subtle">${esc(names.get(match.league))} · ${detail}</p>
          <h4>${crest(match.homeCrestId)}${esc(match.home)} <span>对</span> ${crest(match.awayCrestId)}${esc(match.away)}</h4>
          <div class="football-pick-options">${buttons}</div>${note?`<p class="subtle">${esc(note)}</p>`:''}</article>`;
      }).join('');
      if(shownCards!==markup){rows.innerHTML=markup;shownCards=markup;}
      renderParlay();
      if(!confirm.hidden)updatePayout();
      renderOrders();
    }

    function renderOrders(){
      const picks=Object.values(wallet?.picks??{}).filter(pick=>
        orderFilter==='all'||(orderFilter==='pending'?pick.payout===null:pick.payout!==null));
      picks.sort((a,b)=>(b.placedAt??Date.parse(b.date))-(a.placedAt??Date.parse(a.date)));
      const records=picks.slice(0,visibleOrders).map(pick=>{
        const outcome=sides.find(([side])=>side===pick.side)?.[1];
        const legStatuses={won:'命中',lost:'未命中',void:'按 1 倍结算'};
        const legs=(pick.legs??[]).map(leg=>{
          const side=sides.find(([id])=>id===leg.side)?.[1];
          return `<small>${esc(leg.date)} · ${esc(leg.match)} · ${esc(side)} · ${(1/leg.price).toFixed(2)} 倍${leg.result?' · '+legStatuses[leg.result]:''}</small>`;
        }).join('');
        const settled=pick.payout!==null;
        const result=pick.refunded?'退款 '+points(pick.payout)+' 币':pick.payout?'返还 '+points(pick.payout)+' 币':'未命中';
        const time=Number.isFinite(pick.placedAt)?orderTime.format(pick.placedAt):'比赛日 '+pick.date;
        const settledTime=Number.isFinite(pick.settledAt)?'<small>'+esc(orderTime.format(pick.settledAt))+'</small>':'';
        return `<li><div><strong>${esc(pick.match)}</strong><small>${outcome?esc(outcome)+' · ':''}${(1/pick.price).toFixed(2)} 倍 · 投入 ${points(pick.stake)} 币</small>
          ${legs}<small>${esc(time)}</small></div><div class="football-order-result">
          <strong data-order-state="${settled?'settled':'pending'}">${settled?'已结算':'待结算'}</strong>
          ${settled?'<small>'+esc(result)+'</small>'+settledTime:''}</div></li>`;
      }).join('');
      if(shownHistory!==records){history.innerHTML=records;shownHistory=records;}
      $('footballPickOrdersEmpty').textContent=picks.length?'':!wallet?
        walletError?'暂时无法读取订单，请刷新本栏。':'正在读取订单…':
        orderFilter==='pending'?'暂无待结算订单。':orderFilter==='settled'?'暂无已结算订单。':'暂无投注订单。';
      $('footballPickMoreOrders').hidden=picks.length<=visibleOrders;
    }

    async function run(snapshot){
      const now=Date.now();
      const startWalletRevision=walletRevision;
      try{
        const verifier=fetchJson(wagerEndpoint+'?'+new URLSearchParams({date:snapshot.date,league:snapshot.league}))
          .catch(()=>({available:false,offers:{},quotedAt:null}));
        const currentWallet=await fetchJson(walletEndpoint);
        if(snapshot.rev!==revision)return false;
        if(startWalletRevision===walletRevision)wallet=currentWallet;
        walletError=false;
        if(!nba&&!loadedLegacy){loadedLegacy=true;void fetchLegacy();}
        if(schedule?.date!==snapshot.date||now-schedule.at>55000){
          const data=await fetchJson(scheduleEndpoint+'?date='+encodeURIComponent(snapshot.date));
          if(snapshot.rev!==revision)return false;
          schedule={date:snapshot.date,at:Date.now(),data};
          render();
        }
        const matches=selectedMatches(schedule.data.matches);
        const verification=await verifier;
        if(snapshot.rev!==revision)return false;
        verified=verification;
        if(verified.available){
          const hasOffers=Object.values(verified.offers).some(offer=>offer.prices.some(Boolean));
          status.textContent=hasOffers?'赔率更新 '+quoteTime.format(verified.quotedAt)+'（北京时间）':
            matches.length?'当前暂无可用盘口':'这一天没有所选联赛的比赛';
          render();
          return true;
        }
        status.textContent='服务器暂时无法核对赔率，竞猜暂停';
        render();
        if(nba)return false;
        try{
          if(metadata?.date!==snapshot.date||metadata?.league!==snapshot.league||now-metadata.at>55000){
            const slugs=[...new Set(matches.flatMap(match=>matchSlugs(match).map(item=>item.slug)))];
            const events=await readMarkets(slugs);
            if(snapshot.rev!==revision)return false;
            metadata={date:snapshot.date,league:snapshot.league,at:Date.now(),events};
          }
          const tokens=new Set();
          for(const match of matches){
            if(['final','canceled','abandoned'].includes(match.state))continue;
            for(const item of matchMarket(match,metadata.events)?.markets||[])if(item.open)tokens.add(item.token);
          }
          const live=await readQuotes([...tokens]);
          if(snapshot.rev!==revision)return false;
          quotes=live;quotedAt=Date.now();
          render();
        }catch{}
        return false;
      }catch{
        if(snapshot.rev===revision){
          walletError=!wallet;
          verified=null;quotes=new Map();quotedAt=0;
          status.textContent='暂时无法读取实时赔率或竞猜数据，请稍后刷新';
          render();
        }
        return false;
      }
    }

    function refresh(){
      if(inFlight?.rev===revision)return inFlight.promise;
      const snapshot={date,league,rev:revision};
      const promise=run(snapshot).finally(()=>{if(inFlight?.promise===promise)inFlight=null;});
      inFlight={rev:revision,promise};
      return promise;
    }

    function change(next){
      if(submitting)return;
      date=next;
      revision++;
      verified=null;if(!parlayMode)clearChoice();
      message.textContent='';status.textContent='正在读取赛程和赔率…';
      dateControls();render();
      void refresh();
    }

    leagueTabs?.addEventListener('click',event=>{
      const button=event.target.closest('[data-pick-league]');
      if(!button||submitting||button.dataset.pickLeague===league)return;
      league=button.dataset.pickLeague;
      for(const tab of leagueTabs.querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab===button));
      change(date);
    });
    $('footballPickPrevious').addEventListener('click',()=>change(shift(date,-1)));
    $('footballPickNext').addEventListener('click',()=>change(shift(date,1)));
    dayInput.addEventListener('change',()=>{
      if(dayInput.value&&dayInput.value>=dayInput.min&&dayInput.value<=dayInput.max)change(dayInput.value);
      else dayInput.value=date;
    });
    modes?.addEventListener('click',event=>{
      const button=event.target.closest('[data-wager-mode]');
      if(!button||submitting||retryOrder)return;
      const mode=button.dataset.wagerMode==='parlay';
      if(mode===parlayMode)return;
      setWagerMode(mode);
      message.textContent=parlayMode?'每场选一个结果，选完后输入整张串关的金额。':'';
      render();
    });
    jump?.addEventListener('click',focusConfirmation);
    parlayList?.addEventListener('click',event=>{
      const button=event.target.closest('[data-remove-leg]');
      if(!button||submitting||retryOrder)return;
      selections.delete(button.dataset.removeLeg);
      updateParlay();
      render();
    });
    rows.addEventListener('click',event=>{
      const button=event.target.closest('[data-pick-match]');
      if(!button||submitting)return;
      const match=schedule?.data.matches.find(entry=>String(entry.id)===button.dataset.pickMatch);
      const index=sides.findIndex(([side])=>side===button.dataset.pickSide);
      if(!match||index<0)return;
      const price=verifiedPrice(match.id,index),[side,label]=sides[index];
      if(parlayMode){
        if(retryOrder)return;
        const id=String(match.id),previous=selections.get(id);
        if(previous?.side===side){
          selections.delete(id);
        }else{
          if(!price)return;
          if(!previous&&selections.size>=MAX_PARLAY_LEGS){
            message.textContent='一张串关最多选 '+MAX_PARLAY_LEGS+' 场。';
            return;
          }
          selections.set(id,{id,date,league,side,price,label,kickoff:Date.parse(match.kickoff),match:match.home+' 对 '+match.away});
        }
        message.textContent='';
        updateParlay();
        render();
        return;
      }
      if(!price)return;
      selectSingle({id:String(match.id),date,league,side,price,label,match:match.home+' 对 '+match.away},
        String(Math.min(wallet.balance/100,100)));
      focusConfirmation();
    });
    wagerInput.addEventListener('input',updatePayout);
    $('footballPickCancel').addEventListener('click',()=>{
      if(!submitting){clearChoice();render();}
    });
    commit.addEventListener('click',async()=>{
      const stake=stakeCents(wagerInput.value);
      if(submitting||!choice||(!retryOrder&&!canSubmit(stake)))return;
      const order=retryOrder??{...choice,stake};
      submitting=true;
      updatePayout();
      render();
      try{
        const {status,data,error}=await submitWager(wagerEndpoint,order);
        if(error){
          message.textContent=error;
          retryOrder=null;
          if(order.legs&&(status===409||status===503)){
            await reviewParlayPrices();
          }else{
            clearChoice();
          }
          void refresh();
          return;
        }
        walletRevision++;
        wallet=data;
        message.textContent='订单已提交。盘口开放期间可继续投注。';
        clearChoice();
      }catch{
        retryOrder=order;
        message.textContent='暂未确认结果，可重试同一笔订单。';
      }finally{
        submitting=false;
        updatePayout();
        render();
      }
    });
    $('footballPickOpenOrders').addEventListener('click',()=>{
      orders.open=true;
      orders.scrollIntoView({block:'start'});
      orders.querySelector('summary').focus({preventScroll:true});
    });
    orderFilters.addEventListener('click',event=>{
      const button=event.target.closest('[data-order-filter]');
      if(!button||button.dataset.orderFilter===orderFilter)return;
      orderFilter=button.dataset.orderFilter;
      visibleOrders=20;
      for(const tab of orderFilters.querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab===button));
      renderOrders();
    });
    $('footballPickMoreOrders').addEventListener('click',()=>{visibleOrders+=20;renderOrders();});
    setInterval(()=>{if(!panel.closest('[hidden]')&&!document.hidden)void refresh();},12000);
    dateControls();
    return {refresh};
  }

  return {mount,mountFollow,matchSlugs,matchMarket,yesMarket,askPrices,settleWallet,readMarkets,readQuotes,parlayPrice,MAX_PARLAY_LEGS};
})();
if(typeof module!=='undefined')module.exports=FootballPicks;
