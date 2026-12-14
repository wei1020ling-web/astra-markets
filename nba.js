'use strict';

const NbaBoard=(()=>{
  const beijingDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
  const beijingTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const fixtureDate=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',weekday:'short'});
  const shift=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);

  function mount(view,{get,matchRow,esc}){
    const q=id=>view.querySelector('#'+id);
    const dayInput=q('nbaDate'),status=q('nbaScheduleStatus'),matches=q('nbaMatches');
    const standingsStatus=q('nbaStandingsStatus'),rows=q('nbaStandingsRows'),conferences=q('nbaConferences');
    const dialog=q('nbaTeamDialog'),teamTitle=q('nbaTeamTitle'),teamSeason=q('nbaTeamSeason'),teamStatus=q('nbaTeamStatus');
    const teamMatches=q('nbaTeamMatches'),teamPhases=q('nbaTeamPhases'),retry=q('nbaTeamRetry');
    const crest=id=>/^(?:[1-9]|[12]\d|30)$/.test(id)?
      `<img class="football-crest" src="/api/finance/nba-crests/${id}" width="20" height="20" alt="" loading="lazy" decoding="async">`:'';
    let date=beijingDay.format(Date.now()),dayData=null,dayRequest=0,conference='east',standingData=null;
    let team=null,phase='upcoming',teamRequest=0,teamError=false;
    const teamCache=new Map();

    function dateControls(){
      const today=beijingDay.format(Date.now());
      dayInput.min=shift(today,-30);
      dayInput.max=shift(today,90);
      dayInput.value=date;
      q('nbaPrevious').disabled=date<=dayInput.min;
      q('nbaNext').disabled=date>=dayInput.max;
      q('nbaToday').disabled=date===today;
    }
    function renderSchedule(error=false){
      const data=dayData?.date===date?dayData:null;
      const list=data?.matches??[];
      status.textContent=(list.length?list.length+' 场 · 北京时间':'')+
        (error?(list.length?' · 显示上次赛程':'赛程暂时无法读取。'):
          !data?'正在读取赛程…':data.partial?(list.length?' · 部分赛程待更新':'部分赛程暂未更新。'):
          list.length?'':'当天暂无 NBA 比赛。');
      matches.hidden=!list.length;
      matches.innerHTML=list.map(game=>matchRow(game,'NBA',crest)).join('');
    }
    async function refreshSchedule(){
      const current=date,request=++dayRequest;
      try{
        const result=await get('/api/finance/nba/schedule?date='+current);
        if(request!==dayRequest)return false;
        dayData=result;
        renderSchedule();
        return !result.partial;
      }catch{
        if(request===dayRequest)renderSchedule(true);
        return false;
      }
    }
    function selectDate(next){
      if(!next||next<dayInput.min||next>dayInput.max){dateControls();return;}
      if(next===date)return;
      date=next;
      dateControls();
      renderSchedule();
      void refreshSchedule();
    }
    dayInput.addEventListener('change',()=>selectDate(dayInput.value));
    q('nbaPrevious').addEventListener('click',()=>selectDate(shift(date,-1)));
    q('nbaNext').addEventListener('click',()=>selectDate(shift(date,1)));
    q('nbaToday').addEventListener('click',()=>selectDate(beijingDay.format(Date.now())));
    dateControls();

    function renderStandings(error=false){
      const data=standingData,group=data?.groups.find(entry=>entry.conference===conference);
      const name=conference==='east'?'东部':'西部';
      q('nbaStandingsTitle').textContent='NBA '+name+'排行榜';
      standingsStatus.textContent=data?
        `${esc(data.season??'当前赛季')} · ${error||data.stale?'显示上次数据 · ':''}${beijingTime.format(data.updatedAt)}（北京时间）`:
        error?'排行榜暂时无法读取。':'正在读取战绩…';
      rows.innerHTML=(group?.teams??[]).map(team=>{
        const zone=team.rank<=6?'playoffs':team.rank<=10?'play-in':'';
        return `<tr${zone?' data-nba-zone="'+zone+'"':''}><td>${team.rank}</td><th scope="row">
          <button type="button" class="football-fixture-link football-team-line" data-nba-team="${esc(team.id)}" aria-haspopup="dialog">
            ${crest(team.id)}<span>${esc(team.name)}</span></button></th>
          <td>${team.wins}</td><td>${team.losses}</td><td><strong>${(team.winRate*100).toFixed(1)}%</strong></td>
          <td>${team.behind==null?'—':team.behind.toFixed(1)}</td></tr>`;
      }).join('');
    }
    async function refreshStandings(){
      try{standingData=await get('/api/finance/nba/standings');renderStandings();return !standingData.stale;}
      catch{renderStandings(true);return false;}
    }
    conferences.addEventListener('click',event=>{
      const button=event.target.closest('[data-nba-conference]');
      if(!button)return;
      conference=button.dataset.nbaConference;
      for(const tab of conferences.querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab===button));
      renderStandings();
    });

    function renderTeam(){
      const data=teamCache.get(team?.id),list=data?.[phase]??[];
      const stale=teamError||data?.stale;
      for(const button of teamPhases.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.nbaPhase===phase));
      teamSeason.textContent=data?.season??'本赛季';
      teamStatus.textContent=list.length?
        list.length+' 场 · 北京时间'+(stale?' · 显示上次数据':''):
        stale?'暂时无法读取球队赛程。':!data?'正在读取球队赛程…':phase==='recent'?'暂无完赛记录。':'暂无已公布赛程。';
      retry.hidden=!stale;
      teamMatches.hidden=!list.length;
      teamMatches.innerHTML=list.map(game=>matchRow(game,fixtureDate.format(new Date(game.kickoff)),crest)).join('');
    }
    async function loadTeam(){
      if(!team)return;
      const id=team.id,request=++teamRequest;
      retry.hidden=true;
      try{
        const data=await get('/api/finance/nba/team?team='+encodeURIComponent(id));
        if(request!==teamRequest||!dialog.open)return;
        teamCache.set(id,data);
        teamError=false;
      }catch{
        if(request!==teamRequest||!dialog.open)return;
        teamError=true;
      }
      renderTeam();
    }
    rows.addEventListener('click',event=>{
      const button=event.target.closest('[data-nba-team]');
      if(!button)return;
      team=standingData?.groups.find(group=>group.conference===conference)?.teams.find(row=>row.id===button.dataset.nbaTeam);
      if(!team)return;
      phase='upcoming';
      teamError=false;
      teamTitle.innerHTML=crest(team.id)+'<span>'+esc(team.name)+'赛程</span>';
      renderTeam();
      dialog.showModal();
      dialog.scrollTop=0;
      void loadTeam();
    });
    teamPhases.addEventListener('click',event=>{
      const button=event.target.closest('[data-nba-phase]');
      if(!button)return;
      phase=button.dataset.nbaPhase;
      renderTeam();
    });
    retry.addEventListener('click',loadTeam);
    dialog.addEventListener('close',()=>{
      if(dialog.open)return;
      const id=team?.id;
      team=null;
      teamRequest++;
      if(id)rows.querySelector('[data-nba-team="'+id+'"]')?.focus({preventScroll:true});
    });
    view.addEventListener('error',event=>{
      if(event.target.classList?.contains('football-crest'))event.target.classList.add('is-unavailable');
    },true);
    return {refreshSchedule,refreshStandings};
  }

  return {mount};
})();
