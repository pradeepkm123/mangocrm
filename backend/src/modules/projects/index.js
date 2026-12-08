import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { seed } from './seed.js';

/**
 * Projects: work delivered for a customer (often from a won lead), with a team, tasks, files,
 * linked service tickets and billing documents, a history timeline and a team discussion
 * (the chat module's record thread). Plan feature `leads`.
 */
export default {
  key: 'projects',
  wipe: [{ key: 'projects', label: 'Projects (with their tasks and files)', models: ['Project', 'ProjectTask'], fileKinds: ['project'] }],
  feature: 'leads',
  paths: ['/projects', '/project-tasks'],
  routes(r) {
    r.get('/projects', P('projects.view'), validate({ query: V.listQuery }), C.list);
    r.get('/projects/stats', P('projects.view'), C.stats);
    r.post('/projects', P('projects.create'), validate({ body: V.create }), C.create);
    r.get('/projects/for/:kind/:id', P('projects.view'), validate({ params: V.recordParams }), C.forRecord);
    r.post('/projects/for/:kind/:id', P('projects.create'), validate({ params: V.recordParams, body: V.fromRecord }), C.fromRecord);
    r.get('/projects/:id', P('projects.view'), C.get);
    r.patch('/projects/:id', P('projects.edit'), validate({ body: V.update }), C.update);
    r.delete('/projects/:id', P('projects.delete'), C.remove);
    r.get('/projects/:id/candidates', P('projects.edit'), C.candidates);
    r.post('/projects/:id/members', P('projects.edit'), validate({ body: V.members }), C.members);
    r.get('/projects/:id/tasks', P('projects.view'), C.tasks);
    r.post('/projects/:id/tasks', P('projects.edit'), validate({ body: V.createTask }), C.createTask);
    r.patch('/project-tasks/:id', P('projects.view'), validate({ body: V.updateTask }), C.updateTask);
    r.delete('/project-tasks/:id', P('projects.edit'), C.removeTask);
    r.post('/projects/:id/files', P('projects.view'), validate({ body: V.files }), C.addFiles);
    r.delete('/projects/:id/files/:fileId', P('projects.view'), C.removeFile);
    r.get('/projects/:id/chat-files', P('projects.view'), C.chatFiles);
    r.get('/projects/:id/services', P('projects.view', 'services.view'), C.services);
    r.post('/projects/:id/services', P('projects.edit', 'services.view'), validate({ body: V.linkService }), C.linkService);
    r.delete('/projects/:id/services/:serviceId', P('projects.edit'), C.unlinkService);
    r.get('/projects/:id/finance', P('projects.view'), C.finance);
    r.post('/projects/:id/docs', P('projects.edit', 'billing.view'), validate({ body: V.linkDoc }), C.linkDoc);
    r.delete('/projects/:id/docs/:docId', P('projects.edit'), C.unlinkDoc);
    r.get('/projects/:id/linkable', P('projects.edit'), C.linkable);
    r.get('/projects/:id/history', P('projects.view'), C.history);
    r.get('/projects/:id/report', P('projects.view'), C.report);
  },
  seed,
};
