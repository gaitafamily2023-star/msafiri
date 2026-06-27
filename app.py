from flask import Flask, request, jsonify, send_file
import os
import uuid
from mpesa import MpesaSTKPush

app = Flask(__name__)

# Basic M-Pesa Configuration
# WARNING: In a production app, these should be securely stored in a .env file!
# Using Safaricom Sandbox (Test) credentials by default
app.config['SAFARICOM_CONSUMER_KEY'] = 'YOUR_CONSUMER_KEY'
app.config['SAFARICOM_CONSUMER_SECRET'] = 'YOUR_CONSUMER_SECRET'
app.config['SAFARICOM_SHORTCODE'] = '174379' # Safaricom sandbox till
app.config['SAFARICOM_PASSKEY'] = 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919'
app.config['MPESA_AUTH_URL'] = 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
app.config['MPESA_STK_PUSH_URL'] = 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
app.config['MPESA_QUERY_URL'] = 'https://sandbox.safaricom.co.ke/mpesa/stkpushquery/v1/query'
app.config['FRONTEND_URL'] = 'http://localhost:5000'

@app.route('/')
def home():
    # Serve the msafiri.html frontend as our homepage
    return send_file('msafiri.html')

@app.route('/api/mpesa/pay', methods=['POST'])
def mpesa_pay():
    data = request.json
    
    # We get the phone number from the form, but if you want to hardcode 
    # all payments to go to 0742359234 for testing, we can do it here:
    phone = data.get('phone')
    
    # If you strictly want the payment prompt sent to 0742359234 regardless of the form:
    # phone = '0742359234'
    
    amount = data.get('amount')
    description = data.get('description', 'Driving School Payment')
    
    # Validate the required fields
    if not phone or not amount:
        return jsonify({'success': False, 'error': 'Phone and amount are required'})
        
    # Generate a unique reference for this transaction (max 12 characters)
    reference = str(uuid.uuid4()).replace('-', '')[:12]
    
    # Initiate the STK Push
    result = MpesaSTKPush.initiate_stk_push(
        phone=phone,
        amount=amount,
        reference=reference,
        description=description
    )
    
    return jsonify(result)

@app.route('/api/mpesa/callback', methods=['POST'])
def mpesa_callback():
    """
    Safaricom will send a POST request to this URL when the customer 
    completes or cancels the transaction on their phone.
    """
    data = request.json
    print("\n--- M-Pesa Callback Received ---")
    print(data)
    print("--------------------------------\n")
    
    # Usually you would update your database here to mark the student as paid
    
    return jsonify({"ResultCode": 0, "ResultDesc": "Accepted"})

if __name__ == '__main__':
    # Run the server on port 5000
    app.run(debug=True, port=5000)
