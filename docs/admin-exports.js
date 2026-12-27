import {makeExcel} from './excel-export.js?v=purchase-form-style';
import {filterMerchandise,productStatuses} from './admin-core.js?v=delete-unused-merchandise';

const cell=(value,style)=>({value,style});
const calculate=(formula,style)=>({formula,style});
const rm=cents=>cents==null?null:cents/100;
const heading=labels=>labels.map(label=>cell(label,'heading'));
const statusLabels={active:'Active',pending:'Pending',unpriced:'Unpriced','out-of-stock':'Out of stock'};

export function activeStockWorkbook(products){
  const rows=[heading(['Item code','Item name','Category','Collection','Opening stock','On hand','Selling price (RM)','Unit cost (RM)','Status'])];
  for(const item of filterMerchandise(products,{status:'active'})){
    rows.push([item.code,item.name,item.category,item.collection,item.opening_stock,item.stock,
      cell(rm(item.price_cents),'money'),cell(rm(item.cost_cents),'money'),
      productStatuses(item).map(status=>statusLabels[status]).join(', ')]);
  }
  return makeExcel({name:'Active stock',rows,widths:[22,35,22,19,16,12,21,17,32],filter:'A1:I'+rows.length});
}

function purchasePanels(products){
  const groups=new Map();
  for(const item of filterMerchandise(products,{status:'available'})){
    const group=item.collection||item.category||'Other';
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group).push(item);
  }
  const panels=[[]],limit=42;
  let panel=panels[0];
  for(const [group,items] of [...groups].sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}))){
    items.sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true}));
    for(const [index,item] of items.entries()){
      if(panel.length>=limit||(index===0&&panel.length===limit-1)){
        panel=[];
        panels.push(panel);
      }
      if(index===0||panel.length===0)panel.push({group});
      panel.push(item);
    }
  }
  return panels;
}

export function purchaseFormWorkbook(products){
  const panels=purchasePanels(products);
  const rows=[],merges=[],breaks=[],subtotals=[];
  const fields=['CODE','PRICE (RM)','QTY','TOTAL (RM)'];
  const line=()=>cell(null,'line');
  for(let index=0;index<panels.length;index+=2){
    if(rows.length)breaks.push(rows.length);
    rows.push([cell(index?'Carnival Shop Purchase Form (continued)':'Carnival Shop Purchase Form','title')]);
    merges.push('A'+rows.length+':I'+rows.length);
    if(index===0){
      rows.push(['Name:',line(),line(),line(),null,'Contact Number:',line(),line(),line()],
        ['Date:',line(),line(),line()],[]);
      merges.push('B2:D2','G2:I2','B3:D3');
    }
    const left=panels[index],right=panels[index+1];
    rows.push([...heading(fields),null,...(right?heading(fields):[])]);
    const first=rows.length+1;
    const panelCells=(item,columns,row)=>{
      if(!item)return [];
      if(item.group){
        merges.push(columns[0]+row+':'+columns[3]+row);
        return [cell(item.group,'group'),...Array(3).fill(cell(null,'group'))];
      }
      const [,price,qty]=columns;
      return [cell(item.code,'item'),cell(rm(item.price_cents),'money'),cell(null,'input'),
        calculate('IF('+qty+row+'="","",ROUND('+price+row+'*'+qty+row+',2))','money')];
    };
    for(let line=0;line<Math.max(left.length,right?.length??0);line++){
      const row=rows.length+1,leftCells=panelCells(left[line],['A','B','C','D'],row);
      rows.push([...leftCells,...Array(5-leftCells.length).fill(null),...panelCells(right?.[line],['F','G','H','I'],row)]);
    }
    const total=rows.length+1;
    const subtotal=col=>total===first?cell(0,'totalMoney'):
      calculate('SUM('+col+first+':'+col+(total-1)+')','totalMoney');
    rows.push([cell('SUBTOTAL','total'),cell(null,'total'),cell(null,'total'),subtotal('D'),
      null,...(right?[cell('SUBTOTAL','total'),cell(null,'total'),cell(null,'total'),subtotal('I')]:[])]);
    merges.push('A'+total+':C'+total);
    subtotals.push('D'+total);
    if(right){merges.push('F'+total+':H'+total);subtotals.push('I'+total);}
    rows.push([]);
  }
  const summary=rows.length+1;
  const totals=[
    ['TOTAL',calculate('SUM('+subtotals.join(',')+')','totalMoney')],
    ['PROMOTION DISCOUNT',cell(null,'inputMoney')],
    ['TOTAL PAYABLE',calculate('MAX(0,I'+summary+'-I'+(summary+1)+')','totalMoney')],
    ['AMOUNT RECEIVED',cell(null,'inputMoney')],
    ['CHANGE',calculate('IF(I'+(summary+3)+'="","",ROUND(I'+(summary+3)+'-I'+(summary+2)+',2))','totalMoney')],
  ];
  for(const [label,value] of totals){
    rows.push([null,null,null,null,null,cell(label,'total'),cell(null,'total'),cell(null,'total'),value]);
    merges.push('F'+rows.length+':H'+rows.length);
  }
  return makeExcel({name:'Purchase form',rows,widths:[21,12,6,13,3,21,12,6,13],merges,breaks,purchase:true});
}

export function downloadExcel(name,workbook){
  const href=URL.createObjectURL(workbook),link=document.createElement('a');
  link.href=href;
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
