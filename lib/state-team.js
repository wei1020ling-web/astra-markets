'use strict';

const endpoint='https://datacenter-web.eastmoney.com/api/data/v1/get';
const source='东方财富 Choice';
const rankings={
  value:{column:'MARKET_CAP_SUM',direction:'-1',condition:''},
  increase:{column:'TOTAL_SHARES_CHANGE',direction:'-1',condition:'(TOTAL_SHARES_CHANGE>0)'},
  decrease:{column:'TOTAL_SHARES_CHANGE',direction:'1',condition:'(TOTAL_SHARES_CHANGE<0)'}
};
const dateOf=row=>String(row.REPORT_DATE??'').slice(0,10);
const finite=value=>Number.isFinite(value)?value:null;

async function query(request,report,{column,direction='-1',size,page=1,filter=''}){
  const params=new URLSearchParams({
    reportName:'RPT_NATIONAL_'+report,columns:'ALL',source:'WEB',client:'WEB',
    sortColumns:column,sortTypes:direction,pageNumber:String(page),pageSize:String(size)
  });
  if(filter)params.set('filter',filter);
  const payload=JSON.parse(await request(endpoint+'?'+params,'utf-8',8000));
  if(payload.success===true&&Array.isArray(payload.result?.data))return payload.result;
  if(payload.success===false&&payload.message==='返回数据为空')return {data:[],count:0};
  throw new Error('持仓数据来源暂时不可用');
}

async function reportDates(request,start){
  const {data}=await query(request,'REPORTDATE',{column:'REPORT_DATE',size:100});
  const dates=data.map(row=>({date:dateOf(row),complete:String(row.IS_COMPLETE)==='1'}))
    .filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&row.date>=start)
    .sort((a,b)=>b.date.localeCompare(a.date));
  if(!dates.length)throw new Error('暂无可查的持股报告期');
  return dates;
}

async function stockHoldings(request,date,sort){
  const {column,direction,condition}=rankings[sort];
  const result=await query(request,'STATISTICS',{column,direction,size:50,filter:`(REPORT_DATE='${date}')${condition}`});
  const rows=result.data.filter(row=>dateOf(row)===date&&/^\d{6}$/.test(row.SECURITY_CODE)).map(row=>({
    code:row.SECURITY_CODE,name:row.SECURITY_NAME_ABBR,
    shares:finite(row.TOTAL_SHARES_SUM),shareChange:finite(row.TOTAL_SHARES_CHANGE),
    value:finite(row.MARKET_CAP_SUM),ratio:finite(row.SHARES_RATIO_SUM),institutions:finite(row.ORG_NUM)
  }));
  return {rows,total:finite(result.count)??rows.length};
}

async function institutionHoldings(request,date){
  const options={column:'HOLD_MARKET_CAP',size:100,filter:`(REPORT_DATE='${date}')`};
  const first=await query(request,'ORGHOLD_STATISTICS',options);
  const total=finite(first.count)??first.data.length;
  const covered=[...first.data];
  const pages=finite(first.pages)??Math.ceil(total/(first.data.length||1));
  if(Number.isInteger(pages)&&pages>1&&pages<=10){
    try{
      for(let page=2;page<=pages;page++){
        const next=await query(request,'ORGHOLD_STATISTICS',{...options,page});
        if(next.count!==total)break;
        covered.push(...next.data);
      }
    }catch(_){/* Keep the ranking visible if the full denominator cannot be fetched. */}
  }
  const valid=covered.filter(row=>dateOf(row)===date&&typeof row.HOLDER_NAME==='string'&&row.HOLDER_NAME.trim());
  const uniqueNames=new Set(valid.map(row=>row.HOLDER_NAME.trim()));
  const complete=valid.length===total&&uniqueNames.size===total&&
    valid.every(row=>finite(row.HOLD_MARKET_CAP)!==null&&row.HOLD_MARKET_CAP>=0);
  const sum=complete?valid.reduce((value,row)=>value+row.HOLD_MARKET_CAP,0):0;
  const totalValue=Number.isFinite(sum)&&sum>0?sum:null;
  const rows=valid.slice(0,15).map(row=>{
    const value=finite(row.HOLD_MARKET_CAP);
    return {name:row.HOLDER_NAME,value,count:finite(row.HOLD_COUNT),
      valueShare:totalValue===null?null:value/totalValue*100,
      topStocks:String(row.SECURITY_NAME_ABBR??'').split(',').filter(Boolean)};
  });
  return {rows,total,totalValue};
}

module.exports={source,rankings,reportDates,stockHoldings,institutionHoldings};
