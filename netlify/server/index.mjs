// Use the compiled Nest application to preserve decorator metadata.
process.env.PRIVATE_STORAGE_DRIVER = 'netlify';
await import('../../dist/main.js');
