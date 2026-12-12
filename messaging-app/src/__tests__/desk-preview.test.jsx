import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect, vi, afterEach } from 'vitest'
import { Desk } from '../v2/main.jsx'
import { deskRoute } from '../v2/routing.js'
afterEach(()=>vi.unstubAllGlobals())
it.each([['All',1,4],['Agent wholesale',1,2],['Luxury',0,2],['invalid',1,4]])('shows only decisions for %s', (lane,count,automatic)=>{
  vi.stubGlobal('localStorage',{ getItem:()=>lane })
  const html=renderToStaticMarkup(<Desk/>)
  expect(html.match(/class="row"/g)||[]).toHaveLength(count)
  expect(html).toContain('No live sends')
  expect(html).toContain('System queue</small><strong>'+automatic)
  if(lane==='Luxury') expect(html).toContain('No decisions needed')
  else expect(html).toContain('Review a seller counter')
})
it.each(['address','evidence','builder','survey','delivery','comps'])('keeps %s off Matt’s desk unless there is a decision',job=>{
  expect(deskRoute({job}).owner).toBe('System')
  expect(deskRoute({job,deadlineRisk:true}).owner).toBe('Matt')
  expect(deskRoute({job,identityConflict:true}).owner).toBe('Matt')
  expect(deskRoute({job,providerBlocked:true}).owner).toBe('Operations')
  expect(deskRoute({job,optOut:true}).next).toContain('Suppress')
})
it('keeps unknowns visible',()=>expect(deskRoute({}).owner).toBe('Matt'))

import { decisionQueue } from '../v2/routing.js'
const base={location:'test',lane:'agent',opportunity:'one',reason:'address',job:'address',evidenceRevision:1,observedAt:10}
it('summarizes repeat observations while keeping original age and escalation',()=>{
  const result=decisionQueue([{...base,observedAt:20,deadlineRisk:true},base])
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({firstSeen:10,observations:2,owner:'Matt'})
})
it.each(['location','lane','opportunity','reason','evidenceRevision'])('separates different or missing %s values',field=>{
  expect(decisionQueue([base,{...base,[field]:'new'}])).toHaveLength(2)
  const partial={...base,[field]:null}
  expect(decisionQueue([partial,partial])).toHaveLength(2)
})
it('keeps explicit resolution through an older replay',()=>{
  expect(decisionQueue([{...base,observedAt:20,resolved:true},base])).toHaveLength(0)
})

import { followUpState } from '../v2/routing.js'
const ids={location:'demo',offerId:'a',revision:2,contactId:'one',messageId:'m'}
const receipt={...ids,status:'delivered'}
it.each(Object.keys(ids))('ignores receipts for a different %s',field=>{
  expect(followUpState({...ids,receipts:[{...receipt,[field]:'different'}]})).toBe('Verify send')
})
it.each([['started','Verify send'],['sent','Sent · unconfirmed'],['delivered','Delivered'],['failed','Check delivery'],['undelivered','Check delivery']])('shows %s separately', (status,label)=>{
  expect(followUpState({...ids,receipts:[{...receipt,status}]})).toBe(label)
})
it('stops or pauses reminders despite a receipt',()=>{
  const row={...ids,receipts:[receipt],inboundPending:true}
  expect(followUpState(row)).toBe('Answer first')
  expect(followUpState({...row,optOut:true})).toBe('Stopped')
  expect(followUpState({...row,closed:true})).toBe('Stopped')
  expect(followUpState({...row,manualLock:true})).toBe('Manual review')
})

import { rehabGuide } from '../../../shared/rehab-guide.mjs'
it.each([[999,20,30,50,70],[1000,40,50,70,90],[1499,40,50,70,90],[1500,60,70,90,110],[1999,60,70,90,110],[2000,70,80,100,120],[2500,70,80,100,120],[2501,80,90,110,130]])('uses the correct rehab ranges at %i sqft',(size,...edges)=>{
  for(const [i,scope] of ['Light','Medium','Heavy'].entries()){
    expect(rehabGuide(size,scope)).toEqual({low:edges[i]*1000,reference:edges[i+1]*1000,openEnded:i===2})
  }
})
it('does not invent rehab for unknown scope or size',()=>{
  for(const sqft of [-1,0,undefined,NaN,Infinity]) expect(rehabGuide(sqft,'Light')).toBeNull()
  expect(rehabGuide(1600,'Gut')).toBeNull()
})

import { FloorComparison } from '../RehabPane.jsx'
it('explains the embedded manual vs age-floor gap without applying a price',()=>{
  const html=renderToStaticMarkup(<FloorComparison sqft={1600} yearBuilt={1970} amount={80000} bucket="medium"/>)
  expect(html).toContain('$115,000')
  expect(html).toContain('$35,000 above')
  expect(html).not.toContain('<button')
  expect(renderToStaticMarkup(<FloorComparison sqft={1600} amount={80000} bucket="medium"/>)).toBe('')
})
