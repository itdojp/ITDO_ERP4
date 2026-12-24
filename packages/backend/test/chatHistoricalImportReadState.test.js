
import assert from 'node:assert/strict';
import test from 'node:test';
import { getChatUnreadSummary, markChatAsRead } from '../dist/services/chatReadState.js';

function fixture(mode = 'sequence') {
  const date = n => new Date(Date.UTC(2026, 11, 24, 0, n));
  const rows = [
    { id:'A', roomId:'mirror', activitySequence:1n, createdAt:date(1), deletedAt:null, historicalImport:true },
    { id:'B', roomId:'mirror', activitySequence:2n, createdAt:date(2), deletedAt:null, historicalImport:false },
    { id:'C', roomId:'mirror', activitySequence:3n, createdAt:date(3), deletedAt:null, historicalImport:false },
    { id:'D', roomId:'mirror', activitySequence:4n, createdAt:date(0), deletedAt:null, historicalImport:true },
    { id:'deleted', roomId:'mirror', activitySequence:5n, createdAt:date(4), deletedAt:date(5), historicalImport:false },
    { id:'other', roomId:'other', activitySequence:6n, createdAt:date(4), deletedAt:null, historicalImport:false },
  ];
  let state = mode === 'absent' ? null : { lastReadAt: mode === 'legacy' ? date(2) : date(2), lastReadMessageId:'B', lastReadActivitySequence:mode === 'legacy' ? null : 2n };
  let writes = 0;
  const client = {
    chatMessage: {
      async count({where}) {
        return rows.filter(r => r.roomId === where.roomId && r.deletedAt === where.deletedAt
          && (!Object.hasOwn(where,'historicalImport') || r.historicalImport === where.historicalImport)
          && (!where.activitySequence || r.activitySequence > where.activitySequence.gt)
          && (!where.createdAt || r.createdAt > where.createdAt.gt)).length;
      },
      async findFirst({where, select}) {
        const r=rows.find(r => r.id===where.id && r.roomId===where.roomId && r.deletedAt===where.deletedAt);
        return r ? Object.fromEntries(Object.keys(select).map(k => [k,r[k]])) : null;
      },
    },
    chatReadState:{
      async findUnique() {return state;},
      async createMany({data}) {writes++; if(!state) state={...data};return {count:1};},
      async updateMany({data}) {writes++; if(data.lastReadActivitySequence!==null && (state.lastReadActivitySequence===null || data.lastReadActivitySequence > state.lastReadActivitySequence)) state={...data};return {count:1};},
    },
  };
  return {client,rows,date,writes:()=>writes,state:()=>state};
}
const scope = f => ({roomId:'mirror',userId:'viewer',client:f.client});
test('late-recovered historical D never creates unread and C remains unread',async()=>{
  const f=fixture();
  const d=f.rows.splice(3,1)[0];
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,1);
  f.rows.push(d);
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,1);
  assert.equal(f.writes(),0);
  assert.equal(f.state().lastReadActivitySequence,2n);
});
test('history does not count for a viewer without a read state',async()=>{
  const f=fixture('absent');
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,2);
  assert.equal(f.writes(),0);
});
test('legacy timestamp boundary counts genuinely new post only',async()=>{
  const f=fixture('legacy');
  f.rows.find(r=>r.id==='D').createdAt=f.date(4);
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,1);
});
test('an explicitly selected late historical read marker cannot advance the sequence',async()=>{
  const f=fixture();
  await assert.rejects(markChatAsRead({...scope(f),through:f.date(0),throughMessageId:'D',at:f.date(10)}),{name:'InvalidChatReadBoundaryError'});
  assert.equal(f.writes(),0);
  assert.equal(f.state().lastReadActivitySequence,2n);
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,1);
});
test('the genuine live post can still be marked read',async()=>{
  const f=fixture();
  const res=await markChatAsRead({...scope(f),through:f.date(3),throughMessageId:'C',at:f.date(10)});
  assert.equal(res.lastReadMessageId,'C');
  assert.equal(f.state().lastReadActivitySequence,3n);
  assert.equal((await getChatUnreadSummary(scope(f))).unreadCount,0);
});
test('wrong-room or deleted explicit boundary remains rejected',async()=>{
  const f=fixture();
  for(const id of ['other','deleted']) await assert.rejects(markChatAsRead({...scope(f),through:f.date(4),throughMessageId:id,at:f.date(10)}),{name:'InvalidChatReadBoundaryError'});
  assert.equal(f.writes(),0);
});
