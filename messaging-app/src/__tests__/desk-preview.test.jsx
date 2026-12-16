import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect } from 'vitest'
import { rehabGuide } from '../../../shared/rehab-guide.js'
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
