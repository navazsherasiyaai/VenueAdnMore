const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const connectDB = require('./config/db');
const venuePartnerRoutes = require('./routes/venuePartnerRoutes');
const bookingRoutes = require('./routes/bookingRoutes');
const propertyRoutes = require('./routes/propertyRoutes');
const clientDirectoryRoutes = require('./routes/clientDirectoryRoutes');
const inquiryRoutes = require('./routes/inquiryRoutes');
const adminRoutes = require('./routes/adminRoutes');
const aiRoutes = require('./routes/aiRoutes');
const proposalRoutes = require('./routes/proposalRoutes');
const communicationRoutes = require('./routes/communicationRoutes');
const subscriptionRoutes = require('./routes/subscriptionRoutes');
const { handleStripeWebhook } = require('./controllers/subscriptionWebhookController');
const { startInquiryReminderWorker } = require('./services/inquiryReminderService');
const { startStatusAutomationWorker } = require('./services/statusAutomationService');

// Load env vars
dotenv.config();

// Connect to database
const dbReady = connectDB();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: process.env.FRONTEND_URL || '*',
        methods: ['GET', 'POST']
    }
});

app.set('io', io);

// Enable CORS
app.use(cors());

// Stripe webhook must receive the raw request body for signature verification.
app.post('/api/subscriptions/webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);

// Body parser
app.use(express.json());

// Mount routers
app.use('/api/venue-partner', venuePartnerRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/properties', propertyRoutes);
app.use('/api/client-directory', clientDirectoryRoutes);
app.use('/api/inquiries', inquiryRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/proposals', proposalRoutes);
app.use('/api/communications', communicationRoutes);
app.use('/api/subscriptions', subscriptionRoutes);

io.on('connection', (socket) => {
    socket.on('inquiry:join', (inquiryId) => {
        if (inquiryId) socket.join(`inquiry:${inquiryId}`);
    });

    socket.on('inquiry:leave', (inquiryId) => {
        if (inquiryId) socket.leave(`inquiry:${inquiryId}`);
    });
});

app.get('/', (req, res) => {
    res.send('Venue Partner API is running...');
});

// Global Error Handler
app.use((err, req, res, next) => {
    console.error('GLOBAL ERROR:', err);
    res.status(err.status || 500).json({
        success: false,
        message: err.message || 'Internal Server Error',
        error: process.env.NODE_ENV === 'development' ? err : {}
    });
});

const PORT = process.env.PORT || 5001;

server.listen(PORT, () => {
    console.log(`Venue Partner Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
});

dbReady
    .then(() => {
        startInquiryReminderWorker();
        startStatusAutomationWorker();
    })
    .catch((error) => {
        console.error('Failed to start inquiry reminder worker:', error.message);
    });

// Increase timeout for large file uploads
server.setTimeout(600000); // 10 minutes
server.keepAliveTimeout = 60000;
server.headersTimeout = 65000;
