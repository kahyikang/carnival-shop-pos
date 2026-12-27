const encoder=new TextEncoder();
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const xml=value=>String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'')
  .replace(/[<>&"']/g,char=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[char]));
const sheetNamespace='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNamespace='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace='http://schemas.openxmlformats.org/package/2006/relationships';
const declaration='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const column=index=>String.fromCharCode(65+index);
const styles=['plain','heading','group','input','money','total','totalMoney','inputMoney','title','item','line'];

const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let value=index;
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});

// A small, uncompressed ZIP containing the parts of a single-sheet workbook.
function packageWorkbook(files){
  const parts=[],directory=[];
  let offset=0,directoryLength=0;
  for(const [path,source] of Object.entries(files)){
    const name=encoder.encode(path),data=encoder.encode(declaration+source);
    let crc=0xffffffff;
    for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];
    crc=(crc^0xffffffff)>>>0;
    const local=new DataView(new ArrayBuffer(30)),entry=new DataView(new ArrayBuffer(46));
    local.setUint32(0,0x04034b50,true);
    local.setUint16(4,20,true);
    local.setUint32(14,crc,true);
    local.setUint32(18,data.length,true);
    local.setUint32(22,data.length,true);
    local.setUint16(26,name.length,true);
    entry.setUint32(0,0x02014b50,true);
    entry.setUint16(4,20,true);
    new Uint8Array(entry.buffer).set(new Uint8Array(local.buffer,4,26),6);
    entry.setUint32(42,offset,true);
    parts.push(local.buffer,name,data);
    directory.push(entry.buffer,name);
    offset+=30+name.length+data.length;
    directoryLength+=46+name.length;
  }
  const end=new DataView(new ArrayBuffer(22)),count=Object.keys(files).length;
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,count,true);
  end.setUint16(10,count,true);
  end.setUint32(12,directoryLength,true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end.buffer],{type:mime});
}

function cellMarkup(cell,row,col){
  if(cell==null)return '';
  const {value,formula,style}=typeof cell==='object'?cell:{value:cell};
  const tag='<c r="'+column(col)+row+'" s="'+Math.max(0,styles.indexOf(style))+'"';
  if(formula)return tag+'><f>'+xml(formula)+'</f></c>';
  if(typeof value==='number'&&Number.isFinite(value))return tag+'><v>'+value+'</v></c>';
  if(value==null)return tag+'/>';
  // Write even formula-like item names as literal strings.
  return tag+' t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>';
}

export function makeExcel({name,rows,widths,merges=[],filter,breaks=[],purchase=false}){
  const cells=rows.map((row,index)=>'<row r="'+(index+1)+'"'+(row[0]?.style==='title'?' ht="25" customHeight="1"':'')+'>'+
    row.map((cell,col)=>cellMarkup(cell,index+1,col)).join('')+'</row>').join('');
  const worksheet='<worksheet xmlns="'+sheetNamespace+'"><sheetPr><pageSetUpPr fitToPage="0"/></sheetPr>'+
    '<sheetViews><sheetView workbookViewId="0" showGridLines="0">'+(filter?'<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>':'')+'</sheetView></sheetViews>'+
    '<sheetFormatPr defaultRowHeight="'+(purchase?14:16)+'"/><cols>'+widths.map((width,index)=>'<col min="'+(index+1)+'" max="'+(index+1)+'" width="'+width+'" customWidth="1"/>').join('')+'</cols>'+
    '<sheetData>'+cells+'</sheetData>'+(filter?'<autoFilter ref="'+filter+'"/>':'')+
    (merges.length?'<mergeCells count="'+merges.length+'">'+merges.map(ref=>'<mergeCell ref="'+ref+'"/>').join('')+'</mergeCells>':'')+
    '<printOptions horizontalCentered="1"/><pageMargins left="0.22" right="0.22" top="0.35" bottom="0.35" header="0.15" footer="0.15"/>'+
    '<pageSetup paperSize="9" orientation="'+(purchase?'portrait':'landscape')+'" scale="'+(purchase?84:80)+'"/>'+
    (breaks.length?'<rowBreaks count="'+breaks.length+'" manualBreakCount="'+breaks.length+'">'+breaks.map(id=>'<brk id="'+id+'" min="0" max="16383" man="1"/>').join('')+'</rowBreaks>':'')+'</worksheet>';
  const relationships=entries=>'<Relationships xmlns="'+packageNamespace+'">'+entries.map(([id,type,target])=>
    '<Relationship Id="'+id+'" Type="'+relNamespace+'/'+type+'" Target="'+target+'"/>').join('')+'</Relationships>';
  const fontName=purchase?'Arial':'Calibri';
  const bodyColor=purchase?'000000':'172B24';
  const fills=purchase?['000000','CCCCCC','FFF2CC','E7E7E7']:['164834','DDEBE3','FFF1C6'];
  const gridColor=purchase?'8D8D8D':'D3E0D8';
  const cellStyles=purchase?[
    [0,0,0,0],[0,1,2,1,'center'],[0,2,3,1,'center'],[0,0,4,1,'center'],[4,0,0,1,'center'],
    [0,2,5,3,'left'],[4,2,5,3,'right'],[4,0,4,3,'right'],[0,3,0,0,'center'],[0,0,0,1,'center'],[0,0,0,2],
  ]:[
    [0,0,0,0],[0,1,2,1],[0,2,3,1],[0,0,4,1],[4,0,0,1],
    [0,2,3,1],[4,2,3,1],[4,0,4,1],[0,3,0,0],[0,0,0,0],[0,0,0,0],
  ];
  const border=(color,edges)=>'<border>'+edges.map(edge=>'<'+edge+' style="thin"><color rgb="FF'+color+'"/></'+edge+'>').join('')+'</border>';
  const edges=['left','right','top','bottom'];
  const stylesheet='<styleSheet xmlns="'+sheetNamespace+'"><fonts count="4">'+
    [[purchase?11:10,false,bodyColor],[purchase?10:9,true,'FFFFFF'],[purchase?11:9,true,bodyColor],[purchase?15:16,true,bodyColor]].map(([size,bold,color])=>
      '<font>'+(bold?'<b/>':'')+'<sz val="'+size+'"/><color rgb="FF'+color+'"/><name val="'+fontName+'"/></font>').join('')+
    '</fonts><fills count="'+(fills.length+2)+'"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+
    fills.map(color=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+color+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+
    '</fills><borders count="4"><border/>'+border(gridColor,edges)+border('000000',['bottom'])+border('333333',edges)+
    '</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="'+cellStyles.length+'">'+
    cellStyles.map(([format,font,fill,borderId,align])=>'<xf numFmtId="'+format+'" fontId="'+font+'" fillId="'+fill+'" borderId="'+borderId+'" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"'+
      (align?' applyAlignment="1"><alignment horizontal="'+align+'" vertical="center"/></xf>':'/>')).join('')+
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  return packageWorkbook({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
      [['workbook','sheet.main'],['worksheets/sheet1','worksheet'],['styles','styles']].map(([file,type])=>
        '<Override PartName="/xl/'+file+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.'+type+'+xml"/>').join('')+'</Types>',
    '_rels/.rels':relationships([['rId1','officeDocument','xl/workbook.xml']]),
    'xl/workbook.xml':'<workbook xmlns="'+sheetNamespace+'" xmlns:r="'+relNamespace+'"><sheets><sheet name="'+xml(name)+'" sheetId="1" r:id="rId1"/></sheets><calcPr fullCalcOnLoad="1"/></workbook>',
    'xl/_rels/workbook.xml.rels':relationships([['rId1','worksheet','worksheets/sheet1.xml'],['rId2','styles','styles.xml']]),
    'xl/worksheets/sheet1.xml':worksheet,
    'xl/styles.xml':stylesheet,
  });
}
