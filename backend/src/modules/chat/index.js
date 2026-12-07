import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { seed } from './seed.js';

/**
 * Internal chat: direct messages, groups and discussion threads attached to leads, service
 * tickets and projects. Not plan-gated; every route needs `chat.use`. Live updates go to each
 * member's user room as `changed { entity: 'chat' }`.
 */
export default {
  key: 'chat',
  wipe: [{ key: 'chat', label: 'Team chat messages, groups, photos & voice messages', models: ['Chat', 'ChatMessage'], fileKinds: ['chat'] }],
  paths: ['/chats', '/chat-messages'],
  routes(r) {
    const U = P('chat.use');
    r.get('/chats', U, validate({ query: V.listQuery }), C.list);
    r.get('/chats/unread', U, C.unread);
    r.get('/chats/people', U, validate({ query: V.peopleQuery }), C.people);
    r.post('/chats', U, validate({ body: V.createGroup }), C.createGroup);
    r.post('/chats/dm', U, validate({ body: V.dm }), C.dm);
    r.post('/chats/record', U, validate({ body: V.record }), C.record);
    r.get('/chats/:id', U, C.get);
    r.patch('/chats/:id', U, validate({ body: V.rename }), C.rename);
    r.post('/chats/:id/members', U, validate({ body: V.members }), C.addMembers);
    r.patch('/chats/:id/members/:userId', U, validate({ body: V.memberRole }), C.setRole);
    r.delete('/chats/:id/members/:userId', U, C.removeMember);
    r.post('/chats/:id/leave', U, C.leave);
    r.post('/chats/:id/mute', U, validate({ body: V.mute }), C.mute);
    r.post('/chats/:id/read', U, validate({ body: V.read }), C.read);
    r.get('/chats/:id/messages', U, validate({ query: V.messagesQuery }), C.messages);
    r.post('/chats/:id/messages', U, validate({ body: V.send }), C.send);
    r.get('/chats/:id/files', U, C.files);
    r.patch('/chat-messages/:id', U, validate({ body: V.edit }), C.editMessage);
    r.delete('/chat-messages/:id', U, C.removeMessage);
  },
  seed,
};
