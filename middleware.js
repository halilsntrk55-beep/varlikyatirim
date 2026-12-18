// A ticket can be exchanged only at the intended application.
const audience = 'varlikyatirim.vercel.app';
const issuer = 'https://halilsenturk.com';
const cookie = '__Host-hs_access';
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const proceed = () => new Response(null, {headers:{...headers, 'x-middleware-next':'1'}});
async function verify(action, proof) {
  if (!proof || proof.length > 512) return null;
  const response = await fetch(issuer + '/api/personal-access', {
    method:'POST', redirect:'error', cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,audience,proof})
  });
  return response.ok ? response.json() : null;
}
export default async function middleware(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const deny = () => new Response('Yönetici girişi gerekli. Lütfen halilsenturk.com üzerinden uygulamayı açın.',{
    status:403,headers:{...headers,'Content-Type':'text/plain; charset=utf-8'}
  });
  if (url.hostname !== audience) return deny();
  try {
    if (url.pathname === '/_personal-access' && request.method === 'POST') {
      if (origin !== issuer && origin !== 'https://www.halilsenturk.com') return deny();
      const proof = new URLSearchParams(await request.text()).get('ticket');
      const result = await verify('exchange',proof);
      if (!result?.session) return deny();
      return new Response(null,{status:303,headers:{...headers,Location:url.origin+'/',
        'Set-Cookie':cookie+'='+result.session+'; Max-Age=3600; Path=/; Secure; HttpOnly; SameSite=Lax'}});
    }
    if (!['GET','HEAD'].includes(request.method) && origin && origin !== url.origin) return deny();
    const token = request.headers.get('cookie')?.split(/;\s*/).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
    if ((await verify('check',token))?.ok) return proceed();
    return deny();
  } catch { return deny(); }
}
