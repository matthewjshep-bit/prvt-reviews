// Offline design review. Run from messaging-app with node build-desk.mjs.
import { build } from 'vite'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const bundle = await build({configFile:false, build:{write:false,lib:{entry:'src/v2/main.jsx',name:'ShepDesk',formats:['iife']}},define:{'process.env.NODE_ENV':'"production"'}})
const files = [bundle].flat().flatMap(b=>b.output)
const js = files.find(f=>f.type==='chunk').code
const css = files.find(f=>f.fileName.endsWith('.css')).source
const page = readFileSync('v2.html','utf8').replace('</head>',()=>'<style>'+css+'</style></head>').replace(/<script .*?<\/script>/,()=>'<script>'+js.replaceAll('</script','<\\/script')+'</script>')
mkdirSync('dist',{recursive:true})
writeFileSync('dist/ShepFlips.html',page)
