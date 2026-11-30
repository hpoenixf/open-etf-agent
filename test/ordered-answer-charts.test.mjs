import test from 'node:test';
import assert from 'node:assert/strict';
import {projectOrderedAnswerCharts} from '../src/ordered-answer-charts.mjs';
const A={title:'Retained chart A',integrity:'a'.repeat(64)};
const B={title:'Retained chart B',integrity:'b'.repeat(64)};

test('model-selected blocks, not drawing order, govern path and readback',()=>{
 const parts=[{text:'First discussion',chartIds:[A.integrity]},{text:'Second discussion',chartIds:[B.integrity]}];
 const saved=JSON.stringify({parts,views:[B,A]});
 const {parts:p,views:v}=JSON.parse(saved);
 const a=projectOrderedAnswerCharts(p,v);
 assert.deepEqual(a.items,[
  {type:'markdown',text:'First discussion'},{type:'chart',view:A},
  {type:'markdown',text:'Second discussion'},{type:'chart',view:B},
 ]);
 assert.deepEqual(a.unplaced,[]);
 assert.equal(a.items.filter(x=>x.type==='markdown').map(x=>x.text).join('\n'),'First discussion\nSecond discussion');
});

test('an unknown, ambiguous or repeated chart cannot become an inline claim',()=>{
 const other={...B,title:'Other chart'};
 const a=projectOrderedAnswerCharts([{text:'Text',chartIds:['c'.repeat(64),B.integrity,A.integrity,A.integrity]}],[B,other,A]);
 assert.deepEqual(a.items,[{type:'markdown',text:'Text'},{type:'chart',view:A}]);
 assert.deepEqual(a.unplaced,[B,other]);
});
