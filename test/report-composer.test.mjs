import test from 'node:test';
import assert from 'node:assert/strict';
import {selectedReportBlocks} from '../src/gui/report-composer.mjs';
import {downloadAnswerImage} from '../src/gui/answer-image.mjs';

test('selected saved blocks retain edited order and the sources required by included content',()=>{
 const blocks=[
  {id:'paragraph',kind:'paragraph',requiredSources:['source']},
  {id:'chart',kind:'chart',requiredSources:[]},
  {id:'table',kind:'table',requiredSources:[]},
  {id:'source',kind:'citation',requiredSources:[]},
  {id:'unused',kind:'citation',requiredSources:[]},
 ];
 const selected=new Set(['paragraph','chart','table']);
 const order=['table','chart','paragraph','source','unused'];
 assert.deepEqual(selectedReportBlocks(blocks,order,selected).map(row=>row.id),['table','chart','paragraph','source']);
 assert.deepEqual([...selected],['paragraph','chart','table'],'source closure does not overwrite user choices');
 assert.deepEqual(selectedReportBlocks(blocks,order,new Set(['chart'])).map(row=>row.id),['chart']);
 assert.throws(()=>selectedReportBlocks(blocks,['table','chart','paragraph','source','source'],selected),/INVALID_REPORT_ORDER/);
});

test('strict composed PNG refuses a missing chart before downloading any partial image',async()=>{
 let downloads=0;
 const context=()=>({scale(){},fillRect(){},measureText:text=>({width:text.length*12}),fill(){},stroke(){},save(){},restore(){},translate(){},fillText(){},drawImage(){}});
 const doc={defaultView:{Path2D:class{}},body:{append(){}},createElement(tag){
  return tag==='canvas'?{getContext:context,toBlob(cb){cb(new Blob(['synthetic PNG']));}}:{click(){downloads++;},remove(){}};
 }};
 const figure={tagName:'FIGURE',nodeType:1,children:[{localName:'svg',namespaceURI:'http://www.w3.org/2000/svg',children:[],getAttribute:()=>null}],
  querySelector:key=>key==='figcaption'?{textContent:'无法完整绘制的图'}:null,querySelectorAll:()=>[]};
 const root={tagName:'SECTION',className:'answer-chart-inline',nodeType:1,childNodes:[figure],children:[figure]};
 await assert.rejects(downloadAnswerImage(doc,[root],'boundary',[figure],{strict:true}),/ANSWER_IMAGE_INCOMPLETE/);
 assert.equal(downloads,0,'a partial artifact would contradict the displayed preview');
});
