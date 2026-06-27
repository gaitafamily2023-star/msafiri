import requests
import base64
from datetime import datetime
from flask import current_app
import json

class MpesaError(Exception):
    """Custom exception for M-Pesa errors"""
    pass

class MpesaAuth:
    """Handle M-Pesa authentication"""
    
    @staticmethod
    def get_access_token():
        """Get OAuth access token from Safaricom"""
        try:
            consumer_key = current_app.config['SAFARICOM_CONSUMER_KEY']
            consumer_secret = current_app.config['SAFARICOM_CONSUMER_SECRET']
            auth_url = current_app.config['MPESA_AUTH_URL']
            
            if not consumer_key or not consumer_secret:
                raise MpesaError("M-Pesa credentials not configured")
            
            # Create basic auth header
            credentials = f"{consumer_key}:{consumer_secret}"
            encoded = base64.b64encode(credentials.encode()).decode()
            
            headers = {
                'Authorization': f'Basic {encoded}'
            }
            
            response = requests.get(auth_url, headers=headers, timeout=10)
            response.raise_for_status()
            
            data = response.json()
            return data.get('access_token')
        
        except requests.RequestException as e:
            raise MpesaError(f"Failed to get access token: {str(e)}")
        except Exception as e:
            raise MpesaError(f"Authentication error: {str(e)}")

class MpesaSTKPush:
    """Handle M-Pesa STK Push (Lipa Na M-Pesa Online)"""
    
    @staticmethod
    def normalize_phone(phone):
        """
        Normalize phone number to 254XXXXXXXXX format
        Accepts: 0712345678, +254712345678, 254712345678
        """
        # Remove any non-digit characters except +
        phone = phone.replace('+', '').replace(' ', '').replace('-', '')
        
        # Remove leading 0 if present
        if phone.startswith('0'):
            phone = phone[1:]
        
        # Add 254 prefix if not present
        if not phone.startswith('254'):
            phone = '254' + phone
        
        return phone
    
    @staticmethod
    def generate_password(shortcode, passkey, timestamp):
        """
        Generate the password for STK push
        Formula: base64(shortcode + passkey + timestamp)
        """
        password_string = f"{shortcode}{passkey}{timestamp}"
        password = base64.b64encode(password_string.encode()).decode()
        return password
    
    @staticmethod
    def initiate_stk_push(phone, amount, reference, description):
        """
        Initiate STK push for payment
        
        Args:
            phone: Customer phone number (will be normalized)
            amount: Amount in KES
            reference: Order/Reference ID
            description: Description of transaction
        
        Returns:
            {
                'success': bool,
                'checkout_request_id': str (if successful),
                'merchant_request_id': str (if successful),
                'error': str (if failed)
            }
        """
        try:
            # Get configuration
            shortcode = current_app.config['SAFARICOM_SHORTCODE']
            stk_url = current_app.config['MPESA_STK_PUSH_URL']
            passkey = current_app.config['SAFARICOM_PASSKEY']
            
            if not passkey:
                raise MpesaError("M-Pesa passkey not configured")
            
            # Normalize phone number
            phone = MpesaSTKPush.normalize_phone(phone)
            
            # Generate timestamp
            timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
            
            # Generate password
            password = MpesaSTKPush.generate_password(shortcode, passkey, timestamp)
            
            # Get access token
            access_token = MpesaAuth.get_access_token()
            
            # Prepare request payload
            payload = {
                'BusinessShortCode': shortcode,
                'Password': password,
                'Timestamp': timestamp,
                'TransactionType': 'CustomerPayBillOnline',
                'Amount': int(amount),
                'PartyA': phone,
                'PartyB': shortcode,
                'PhoneNumber': phone,
                'CallBackURL': f"{current_app.config['FRONTEND_URL']}/api/mpesa/callback",
                'AccountReference': str(reference)[:12],  # Max 12 chars
                'TransactionDesc': description[:13]  # Max 13 chars
            }
            
            headers = {
                'Authorization': f'Bearer {access_token}',
                'Content-Type': 'application/json'
            }
            
            # Make request
            response = requests.post(
                stk_url,
                json=payload,
                headers=headers,
                timeout=30
            )
            
            response.raise_for_status()
            data = response.json()
            
            # Check response
            if data.get('ResponseCode') == '0':
                return {
                    'success': True,
                    'checkout_request_id': data.get('CheckoutRequestID'),
                    'merchant_request_id': data.get('MerchantRequestID'),
                    'message': data.get('ResponseDescription', 'STK push initiated')
                }
            else:
                error_msg = data.get('ResponseDescription', 'Unknown error')
                return {
                    'success': False,
                    'error': error_msg
                }
        
        except MpesaError as e:
            return {
                'success': False,
                'error': str(e)
            }
        except requests.RequestException as e:
            return {
                'success': False,
                'error': f"Network error: {str(e)}"
            }
        except Exception as e:
            return {
                'success': False,
                'error': f"Unexpected error: {str(e)}"
            }
    
    @staticmethod
    def query_stk_status(checkout_request_id):
        """
        Query the status of an STK push request
        
        Args:
            checkout_request_id: The CheckoutRequestID from initiate_stk_push
        
        Returns:
            {
                'success': bool,
                'result_code': str,
                'result_desc': str,
                'mpesa_receipt_number': str (if completed successfully)
            }
        """
        try:
            shortcode = current_app.config['SAFARICOM_SHORTCODE']
            query_url = current_app.config['MPESA_QUERY_URL']
            passkey = current_app.config['SAFARICOM_PASSKEY']
            
            timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
            password = MpesaSTKPush.generate_password(shortcode, passkey, timestamp)
            
            access_token = MpesaAuth.get_access_token()
            
            payload = {
                'BusinessShortCode': shortcode,
                'Password': password,
                'Timestamp': timestamp,
                'CheckoutRequestID': checkout_request_id
            }
            
            headers = {
                'Authorization': f'Bearer {access_token}',
                'Content-Type': 'application/json'
            }
            
            response = requests.post(
                query_url,
                json=payload,
                headers=headers,
                timeout=30
            )
            
            response.raise_for_status()
            data = response.json()
            
            result_code = data.get('ResultCode', '-1')
            result_desc = data.get('ResultDesc', 'Unknown')
            
            return {
                'success': True,
                'result_code': result_code,
                'result_desc': result_desc,
                'mpesa_receipt_number': data.get('MpesaReceiptNumber')
            }
        
        except Exception as e:
            return {
                'success': False,
                'error': str(e)
            }
