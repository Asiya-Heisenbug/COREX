'use strict';

const express = require('express');
const QRCode = require('qrcode');
const { wrap, auth, forbidden, notFound, conflict } = require('../http');
const svc = require('../services/passes');

const r = express.Router();

r.post('/', auth('student'), wrap(async (req, res) => {
  res.status(201).json({ pass: await svc.createPass(req.user, req.body || {}) });
}));

r.get('/', auth(), wrap(async (req, res) => {
  res.json(await svc.listPasses(req.query, req.user));
}));

r.get('/queue', auth('faculty', 'hod', 'admin'), wrap(async (req, res) => {
  const out = await svc.listPasses({ status: 'PENDING', limit: 200 }, req.user);
  out.items = out.items.filter((pass) => {
    if (req.user.role === 'admin') return pass.status.startsWith('PENDING');
    if (req.user.role === 'faculty') {
      return ['mentor', 'faculty'].includes(pass.approval_stage)
        && pass.mentor_id === req.user.id;
    }
    return pass.approval_stage === 'hod' && pass.hod_id === req.user.id;
  });
  res.json(out);
}));

r.get('/mine/active', auth('student'), wrap(async (req, res) => {
  const { items } = await svc.listPasses({ status: svc.ACTIVE_PUBLIC.join(','), limit: 1 }, req.user);
  res.json({ pass: items[0] || null });
}));

async function loadVisible(req) {
  const pass = await svc.getPass(req.params.id);
  if (!pass) throw notFound('Pass not found');
  if (req.user.role === 'student' && pass.student_id !== req.user.id) throw forbidden('This is not your pass');
  if (req.user.role === 'faculty' && !pass.approvals.some((approval) => approval.by_user_id === req.user.id) && pass.mentor_id !== req.user.id) {
    throw forbidden('This request is not assigned to you');
  }
  if (req.user.role === 'hod' && !pass.approvals.some((approval) => approval.by_user_id === req.user.id) && pass.hod_id !== req.user.id) {
    throw forbidden('This request is not assigned to you');
  }
  return pass;
}

r.get('/:id', auth(), wrap(async (req, res) => {
  const pass = await loadVisible(req);
  const settings = await require('../services/settings').getSettings();
  res.json({ pass, evaluation: svc.evaluate(pass, settings) });
}));

r.post('/:id/approve', auth('faculty', 'hod', 'admin'), wrap(async (req, res) => {
  res.json({ pass: await svc.decide(req.params.id, req.user, 'approve', req.body && req.body.note) });
}));

r.post('/:id/reject', auth('faculty', 'hod', 'admin'), wrap(async (req, res) => {
  res.json({ pass: await svc.decide(req.params.id, req.user, 'reject', req.body && req.body.note) });
}));

r.post('/:id/cancel', auth('student', 'admin'), wrap(async (req, res) => {
  res.json({ pass: await svc.cancel(req.params.id, req.user) });
}));

r.get('/:id/qr', auth('student', 'admin'), wrap(async (req, res) => {
  const pass = await loadVisible(req);
  if (!['APPROVED', 'OUT'].includes(pass.status)) throw conflict(`No QR code is available while the pass is ${pass.status}`);
  const codes = await svc.qrToken(pass);
  const options = { errorCorrectionLevel: 'M', margin: 1, width: 320 };
  const [exitSvg, returnSvg, exitDataUrl, returnDataUrl] = await Promise.all([
    QRCode.toString(codes.exit_token, { ...options, type: 'svg' }),
    QRCode.toString(codes.return_token, { ...options, type: 'svg' }),
    QRCode.toDataURL(codes.exit_token, options),
    QRCode.toDataURL(codes.return_token, options),
  ]);
  const activeIsReturn = pass.status === 'OUT';
  res.json({
    ...codes,
    svg: activeIsReturn ? returnSvg : exitSvg,
    data_url: activeIsReturn ? returnDataUrl : exitDataUrl,
    exit_svg: exitSvg,
    return_svg: returnSvg,
    exit_data_url: exitDataUrl,
    return_data_url: returnDataUrl,
    pass,
  });
}));

module.exports = r;
