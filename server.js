const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const ENV = (process.env.MPESA_ENV || 'sandbox').toLowerCase();
const CONSUMER_KEY = process.env.MPESA_CONSUMER_KEY || '';
const CONSUMER_SECRET = process.env.MPESA_CONSUMER_SECRET || '';
const SHORTCODE = process.env.MPESA_SHORTCODE || '';
const PASSKEY = process.env.MPESA_PASSKEY || '';
const CALLBACK_PATH = process.env.MPESA_CALLBACK_PATH || '/api/mpesa/callback';
const CALLBACK_URL = `${BASE_URL.replace(/\/$/, '')}${CALLBACK_PATH.startsWith('/') ? CALLBACK_PATH : `/${CALLBACK_PATH}`}`;

const DB_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DB_DIR, 'enrollments.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const COURSE_PRICES = {
  'Starter Licence — KSh 12,000': 12000,
  'Standard Licence — KSh 18,500': 18500,
  'Professional PSV — KSh 26,000': 26000,
  'Refresher / Advanced': 8000,
  'Theory Exam Prep Only': 5000
};

app.use(cors());
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

ensureDb();

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, env: ENV, callbackUrl: CALLBACK_URL });
});

app.get('/api/courses', (_req, res) => {
  res.json(Object.entries(COURSE_PRICES).map(([course, amount]) => ({ course, amount })));
});

app.post('/api/enrollments', async (req, res) => {
  try {
    const payload = normalizeEnrollment(req.body || {});
    const errors = validateEnrollment(payload);

    if (errors.length) {
      return res.status(400).json({ ok: false, errors });
    }

    const amount = COURSE_PRICES[payload.course];
    const localId = crypto.randomUUID();
    const record = {
      id: localId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'pending',
      paymentStatus: 'initiated',
      amount,
      currency: 'KES',
      ...payload
    };

    const stk = await sendStkPush({ phone: payload.phone, amount, accountReference: localId, description: `${payload.firstName} ${payload.lastName} - ${payload.course}`.slice(0, 40) });

    record.checkoutRequestID = stk.CheckoutRequestID;
    record.merchantRequestID = stk.MerchantRequestID;
    record.customerMessage = stk.CustomerMessage || 'STK prompt sent';

    upsertEnrollment(record);

    return res.status(201).json({
      ok: true,
      enrollmentId: localId,
      checkoutRequestID: stk.CheckoutRequestID,
      customerMessage: record.customerMessage,
      amount,
      course: payload.course
    });
  } catch (error) {
    console.error('Enrollment creation failed:', error);
    return res.status(500).json({
      ok: false,
      message: error.message || 'Failed to start enrollment payment.'
    });
  }
});

app.get('/api/enrollments/status/:checkoutRequestID', (req, res) => {
  const record = getEnrollments().find(item => item.checkoutRequestID === req.params.checkoutRequestID);

  if (!record) {
    return res.status(404).json({ ok: false, message: 'Enrollment not found.' });
  }

  res.json({
    ok: true,
    enrollment: {
      id: record.id,
      status: record.status,
      paymentStatus: record.paymentStatus,
      resultCode: record.resultCode || null,
      resultDesc: record.resultDesc || null,
      receiptNumber: record.receiptNumber || null,
      transactionDate: record.transactionDate || null,
      phone: maskPhone(record.phone),
      amount: record.amount,
      course: record.course,
      updatedAt: record.updatedAt
    }
  });
});

app.post(CALLBACK_PATH, (req, res) => {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback) {
      return res.status(400).json({ ok: false, message: 'Invalid callback payload.' });
    }

    const items = stkCallback.CallbackMetadata?.Item || [];
    const metadata = Object.fromEntries(items.filter(Boolean).map(item => [item.Name, item.Value]));

    const records = getEnrollments();
    const index = records.findIndex(item => item.checkoutRequestID === stkCallback.CheckoutRequestID);

    if (index === -1) {
      records.push({
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'callback_only',
        paymentStatus: stkCallback.ResultCode === 0 ? 'paid' : 'failed',
        checkoutRequestID: stkCallback.CheckoutRequestID,
        merchantRequestID: stkCallback.MerchantRequestID,
        resultCode: stkCallback.ResultCode,
        resultDesc: stkCallback.ResultDesc,
        amount: metadata.Amount || null,
        receiptNumber: metadata.MpesaReceiptNumber || null,
        phone: metadata.PhoneNumber ? String(metadata.PhoneNumber) : null,
        transactionDate: metadata.TransactionDate || null
      });
      saveEnrollments(records);
      return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    }

    records[index] = {
      ...records[index],
      updatedAt: new Date().toISOString(),
      status: stkCallback.ResultCode === 0 ? 'confirmed' : 'payment_failed',
      paymentStatus: stkCallback.ResultCode === 0 ? 'paid' : 'failed',
      resultCode: stkCallback.ResultCode,
      resultDesc: stkCallback.ResultDesc,
      receiptNumber: metadata.MpesaReceiptNumber || null,
      transactionDate: metadata.TransactionDate || null,
      phone: metadata.PhoneNumber ? String(metadata.PhoneNumber) : records[index].phone,
      rawCallback: req.body
    };

    saveEnrollments(records);
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    console.error('Callback handling failed:', error);
    return res.status(500).json({ ok: false, message: 'Callback processing failed.' });
  }
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, message: 'API route not found.' });
  }
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`SafeDrive backend running on ${BASE_URL}`);
  console.log(`M-Pesa environment: ${ENV}`);
  console.log(`Callback URL: ${CALLBACK_URL}`);
});

function normalizeEnrollment(input) {
  return {
    firstName: String(input.firstName || '').trim(),
    lastName: String(input.lastName || '').trim(),
    phone: normalizeKenyaPhone(input.phone || ''),
    email: String(input.email || '').trim(),
    course: String(input.course || '').trim(),
    message: String(input.message || '').trim()
  };
}

function validateEnrollment(data) {
  const errors = [];
  if (!data.firstName) errors.push('First name is required.');
  if (!data.lastName) errors.push('Last name is required.');
  if (!data.phone) errors.push('A valid Kenyan phone number is required.');
  if (!data.email || !/^\S+@\S+\.\S+$/.test(data.email)) errors.push('A valid email address is required.');
  if (!data.course || !(data.course in COURSE_PRICES)) errors.push('Please select a valid course.');
  return errors;
}

function normalizeKenyaPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if (digits.length === 9 && digits.startsWith('7')) return `254${digits}`;
  return '';
}

function maskPhone(phone) {
  if (!phone) return null;
  return `${phone.slice(0, 6)}****${phone.slice(-2)}`;
}

async function sendStkPush({ phone, amount, accountReference, description }) {
  const timestamp = buildTimestamp();
  const password = Buffer.from(`${SHORTCODE}${PASSKEY}${timestamp}`).toString('base64');
  const accessToken = await getAccessToken();
  const url = ENV === 'live'
    ? 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
    : 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      BusinessShortCode: SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(Number(amount)),
      PartyA: phone,
      PartyB: SHORTCODE,
      PhoneNumber: phone,
      CallBackURL: CALLBACK_URL,
      AccountReference: accountReference.slice(0, 12),
      TransactionDesc: description || 'Course enrollment'
    })
  });

  const data = await response.json();
  if (!response.ok || data.ResponseCode !== '0') {
    throw new Error(data.errorMessage || data.errorCode || data.ResponseDescription || 'M-Pesa STK push failed.');
  }

  return data;
}

async function getAccessToken() {
  if (!CONSUMER_KEY || !CONSUMER_SECRET || !SHORTCODE || !PASSKEY) {
    throw new Error('Missing M-Pesa environment variables. Fill in the .env file first.');
  }

  const auth = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString('base64');
  const url = ENV === 'live'
    ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
    : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';

  const response = await fetch(url, {
    headers: { Authorization: `Basic ${auth}` }
  });
  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error(data.errorMessage || 'Could not fetch M-Pesa access token.');
  }

  return data.access_token;
}

function buildTimestamp() {
  const now = new Date();
  const parts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0')
  ];
  return parts.join('');
}

function ensureDb() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, '[]', 'utf8');
}

function getEnrollments() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveEnrollments(records) {
  fs.writeFileSync(DB_FILE, JSON.stringify(records, null, 2), 'utf8');
}

function upsertEnrollment(record) {
  const records = getEnrollments();
  const index = records.findIndex(item => item.id === record.id);
  if (index >= 0) {
    records[index] = record;
  } else {
    records.push(record);
  }
  saveEnrollments(records);
}