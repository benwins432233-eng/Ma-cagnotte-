require('http').createServer(require('./lib/app')).listen(process.env.PORT||3000,()=>console.log('Ma Cagnotte démarrée'));
