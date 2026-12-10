import * as desk from '../../services/service.service.js';
import { ok } from '../../utils/errors.js';
import * as J from './jobs.service.js';
import * as M from './materials.service.js';
import * as W from './warranty.service.js';
import * as O from './ops.service.js';
import * as R from './report.service.js';
import * as X from './visits.service.js';

const q = (req) => req.valid?.query || req.query;
const ticket = (fn) => async (req, res) => { await fn(req); ok(res, await desk.get(req.ctx, req.params.id)); };
const send = (fn, status = 200) => async (req, res) => {
  const r = await fn(req);
  if (r === undefined) return res.status(204).end();
  if (r && r.data !== undefined && r.meta !== undefined) return res.status(status).json(r);
  return ok(res, r, undefined, status);
};

export const jobs = {
  dashboard: send((req) => J.dashboard(req.ctx)),
  list: send((req) => J.myJobs(req.ctx, q(req))),
  detail: send((req) => J.jobDetail(req.ctx, req.params.id)),
  start: send((req) => J.start(req.ctx, req.params.id, req.body)),
  location: send((req) => J.pinLocation(req.ctx, req.params.id, req.body)),
  addPhotos: send((req) => J.addPhotos(req.ctx, req.params.id, req.body), 201),
  removePhoto: send((req) => J.removePhoto(req.ctx, req.params.id, req.params.fileId)),
  addExtra: send((req) => J.addExtra(req.ctx, req.params.id, req.body), 201),
  removeExtra: send((req) => J.removeExtra(req.ctx, req.params.id, req.params.eid)),
  requestDiscount: send((req) => J.requestDiscount(req.ctx, req.params.id, req.body), 201),
  withdrawDiscount: send((req) => J.withdrawDiscount(req.ctx, req.params.id)),
  decideDiscount: send((req) => J.decideDiscount(req.ctx, req.params.id, req.body)),
  pendingDiscounts: send((req) => J.pendingDiscounts(req.ctx)),
  sign: send((req) => J.sign(req.ctx, req.params.id, req.body)),
  done: send((req) => J.done(req.ctx, req.params.id, req.body)),
  pending: send((req) => J.markPending(req.ctx, req.params.id, req.body)),
  review: send((req) => J.review(req.ctx, req.params.id, req.body)),
  settle: send((req) => J.settle(req.ctx, req.params.id, req.body), 201),
  previous: send((req) => X.previous(req.ctx, req.params.id)),
  visit: send((req) => X.visit(req.ctx, req.params.id, req.params.visitId)),
  workbill: send((req) => J.workbill(req.ctx, req.params.id, req.body), 201),
  saveQuote: send((req) => J.saveQuote(req.ctx, req.params.id, req.body)),
  makeBill: send((req) => J.makeBill(req.ctx, req.params.id, req.body), 201),
  crewOptions: send((req) => X.crewOptions(req.ctx, req.params.id)),
  reallocate: send((req) => X.reallocate(req.ctx, req.params.id, req.body)),
  editCustomer: send((req) => X.editCustomer(req.ctx, req.params.id, req.body)),
  addVoice: send((req) => X.addVoice(req.ctx, req.params.id, req.body), 201),
  removeVoice: send((req) => X.removeVoice(req.ctx, req.params.id, req.params.fileId)),
  approveReview: ticket((req) => R.approveReview(req.ctx, req.params.id, req.body)),
  rotateReport: send((req) => R.rotateReportLink(req.ctx, req.params.id)),
};

export const report = {
  settings: send((req) => R.getReportSettings(req.ctx)),
  save: send((req) => R.saveReportSettings(req.ctx, req.body)),
  /** No login: the token in the link is the capability. */
  public: async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    ok(res, await R.publicReport(req.params.token));
  },
};

export const materials = {
  request: ticket((req) => M.request(req.ctx, req.params.id, req.body)),
  cancel: ticket((req) => M.cancelRequest(req.ctx, req.params.id, req.params.mid)),
  issue: ticket((req) => M.issueDirect(req.ctx, req.params.id, req.body)),
  approve: ticket((req) => M.approve(req.ctx, req.params.id, req.params.mid, req.body)),
  reject: ticket((req) => M.reject(req.ctx, req.params.id, req.params.mid, req.body)),
  usage: ticket((req) => M.usage(req.ctx, req.params.id, req.body)),
  price: ticket((req) => M.price(req.ctx, req.params.id, req.params.mid, req.body)),
  returns: ticket((req) => M.returns(req.ctx, req.params.id, req.body)),
  pending: send((req) => M.pendingRequests(req.ctx)),
  products: send((req) => M.pickProducts(req.ctx, q(req))),
  issues: send((req) => M.listIssues(req.ctx, q(req))),
  reason: send((req) => M.giveReason(req.ctx, req.params.id, req.body)),
  receive: send((req) => M.receiveIssue(req.ctx, req.params.id, req.body)),
  decide: send((req) => M.decide(req.ctx, req.params.id, req.body)),
};

export const warranty = {
  list: send((req) => W.list(req.ctx, q(req))),
  get: send((req) => W.get(req.ctx, req.params.id)),
  create: send((req) => W.create(req.ctx, req.body), 201),
  update: send((req) => W.update(req.ctx, req.params.id, req.body)),
  status: send((req) => W.setStatus(req.ctx, req.params.id, req.body)),
  note: send((req) => W.addNote(req.ctx, req.params.id, req.body), 201),
  transport: send((req) => W.addTransport(req.ctx, req.params.id, req.body), 201),
  updateTransport: send((req) => W.updateTransport(req.ctx, req.params.id, req.params.tid, req.body)),
  removeTransport: send((req) => W.removeTransport(req.ctx, req.params.id, req.params.tid)),
  photos: send((req) => W.addPhotos(req.ctx, req.params.id, req.body), 201),
  removePhoto: send((req) => W.removePhoto(req.ctx, req.params.id, req.params.fileId)),
  voice: send((req) => W.addVoice(req.ctx, req.params.id, req.body), 201),
  removeVoice: send((req) => W.removeVoice(req.ctx, req.params.id, req.params.fileId)),
  customerPayment: send((req) => W.customerPayment(req.ctx, req.params.id, req.body), 201),
  convert: send((req) => W.convert(req.ctx, req.params.id), 201),
  remove: send(async (req) => { await W.remove(req.ctx, req.params.id); }),
  partners: send((req) => W.listPartners(req.ctx, req.query)),
  engineers: send((req) => W.engineerChoices(req.ctx)),
  gstin: send((req) => W.gstin(req.ctx, req.params)),
  partner: send((req) => W.getPartner(req.ctx, req.params.id)),
  createPartner: send((req) => W.createPartner(req.ctx, req.body), 201),
  updatePartner: send((req) => W.updatePartner(req.ctx, req.params.id, req.body)),
  payPartner: send((req) => W.payPartner(req.ctx, req.params.id, req.body), 201),
  removePartnerPayment: send(async (req) => { await W.removePartnerPayment(req.ctx, req.params.id); }),
};

export const ops = {
  config: send((req) => O.getConfig(req.ctx)),
  setConfig: send((req) => O.setConfig(req.ctx, req.body)),
  addType: send((req) => O.addServiceType(req.ctx, req.params.kind, req.body.name), 201),
  removeType: send((req) => O.removeServiceType(req.ctx, req.params.kind, req.valid.query.name)),
  crew: send((req) => O.crewStats(req.ctx, q(req))),
  engineers: send((req) => O.engineers(req.ctx)),
  collections: send((req) => O.overview(req.ctx)),
  accounts: send((req) => O.pickAccounts(req.ctx)),
  confirm: send((req) => O.confirm(req.ctx, req.body)),
};
