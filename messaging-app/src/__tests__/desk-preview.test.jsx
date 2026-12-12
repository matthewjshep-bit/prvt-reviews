import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect, vi, afterEach } from 'vitest'
import { Desk } from '../v2/main.jsx'
afterEach(()=>vi.unstubAllGlobals())
it.each([['All',5],['Agent wholesale',3],['Luxury',2],['invalid',5]])('isolates %s opportunity rows', (lane,count)=>{
  vi.stubGlobal('localStorage',{ getItem:()=>lane })
  const html=renderToStaticMarkup(<Desk/>)
  expect(html.match(/class="row"/g)).toHaveLength(count)
  expect(html).toContain('No live sends')
  if(lane==='Luxury') {
    expect(html).toContain('Verified builder bids')
    expect(html).not.toContain('Kirkland')
  }
  if(lane==='Agent wholesale') expect(html).not.toContain('Bellevue')
})
