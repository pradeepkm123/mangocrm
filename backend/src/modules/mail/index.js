import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import * as C from './controller.js';
import * as V from './validators.js';

/** Mail: personal mailboxes (SMTP + IMAP), organisation relay, send log. Plan feature `whatsapp` covers Mail too. */
export default {
  key: 'mail',
  wipe: [{ key: 'mail', label: 'Mail sent from the CRM (log)', models: ['MailLog'] }],
  feature: 'whatsapp',
  paths: ['/mail'],
  routes(r) {
    const use = P('mail.use');
    const manage = P('mail.manage');
    r.get('/mail/me', use, C.status);
    r.put('/mail/me', use, validate({ body: V.account }), C.saveAccount);
    r.post('/mail/me/test', use, C.testAccount);
    r.delete('/mail/me', use, C.disconnect);
    r.get('/mail/relay', manage, C.getRelay);
    r.put('/mail/relay', manage, validate({ body: V.relay }), C.saveRelay);
    r.post('/mail/relay/test', manage, C.testRelay);
    r.delete('/mail/relay', manage, C.removeRelay);
    r.post('/mail/send', use, validate({ body: V.send }), C.send);
    r.get('/mail/drafts/billing/:id', use, validate({ params: V.docParams }), C.docDraft);
    r.get('/mail/related/:kind/:id', use, validate({ params: V.relatedParams }), C.related);
    r.get('/mail/log', use, validate({ query: V.log }), C.log);
    r.get('/mail/inbox', use, validate({ query: V.inbox }), C.inbox);
    r.get('/mail/messages/:uid', use, validate({ params: V.uidParams, query: V.msgQuery }), C.message);
    r.post('/mail/messages/:uid/seen', use, validate({ params: V.uidParams, body: V.seen }), C.seen);
    r.get('/mail/messages/:uid/attachments/:index', use, validate({ params: V.attParams, query: V.msgQuery }), C.attachment);
  },
};
