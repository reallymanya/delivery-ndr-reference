import type { Action, Language, Reason, Slot } from './domain.ts';

const words = {
  en: {
    unreachable: 'We couldn’t reach you on the last delivery attempt. Which day and time should we try again?',
    future: 'You asked for delivery later. Which day and time would work?',
    address: 'The courier couldn’t verify your address. Please share the house or flat number, street, landmark and pincode.',
    refused: 'The courier reported a refusal. Do you still want the parcel, or should it be returned?',
    cod: 'The courier couldn’t collect cash. Would you like to pay online or choose another delivery slot?',
    slot: 'Please choose a day and morning, afternoon or evening.',
    date: 'That date is unavailable. Choose today or one of the next three days, excluding Sunday.',
    pincode: 'We can’t deliver to that pincode. Please send a serviceable six-digit pincode.',
    confirm: 'Please confirm this change:',
    success: 'The transport system accepted your request:',
    reminder: 'A quick reminder about your delivery. Reply here if you’d like us to help.',
    stop: 'You’ve opted out. We won’t send more messages.',
    close: 'I’ll close this chat here. You can contact the delivery support team if you need help.',
    policy: 'I can help with a new delivery attempt or a return. I can’t offer refunds, discounts or free delivery.',
    redirect: 'I can help with this delivery. Do you need a new slot, an address correction, or help with payment?',
    pending: 'We’re still checking whether the transport system accepted the change. Our team can check its status.',
    rejected: 'The transport system did not accept the change. Our delivery team will review it.',
    prepaid: 'Switch to prepaid. The transport system sends the payment link.',
    rto: 'Return the parcel to the sender.',
    morning: 'morning', afternoon: 'afternoon', evening: 'evening', on: 'at'
  },
  hinglish: {
    unreachable: 'Pichli delivery attempt mein aapse baat nahi ho paayi. Kis din aur kis time phir try karein?',
    future: 'Aapne delivery baad mein maangi thi. Kaunsa din aur time theek rahega?',
    address: 'Courier ko address verify nahi hua. House ya flat number, street, landmark aur pincode bhejiye.',
    refused: 'Courier ne bataya ki parcel refuse hua. Aapko parcel chahiye ya sender ko wapas bhejein?',
    cod: 'Courier cash collect nahi kar paaya. Online pay karna hai ya naya delivery slot chahiye?',
    slot: 'Din aur time batayein: subah, dopahar ya shaam.',
    date: 'Us din delivery nahi ho sakti. Aaj se agle teen din ke andar choose karein. Sunday available nahi hai.',
    pincode: 'Is pincode par delivery nahi hai. Sahi chhe digit ka pincode bhejiye.',
    confirm: 'Yeh change confirm kijiye:',
    success: 'Yeh request transport system mein update ho gayi:',
    reminder: 'Delivery ke liye ek reminder. Help chahiye to yahin reply karein.',
    stop: 'Messages band kar diye hain. Aage message nahi aayega.',
    close: 'Main chat yahin band kar raha hoon. Help ke liye delivery support se baat kar sakte hain.',
    policy: 'Main nayi delivery ya return mein help kar sakta hoon. Refund, discount ya free delivery offer nahi kar sakta.',
    redirect: 'Main is delivery mein help kar sakta hoon. Naya slot, address change ya payment help chahiye?',
    pending: 'Transport system ne change accept kiya ya nahi, hum abhi check kar rahe hain.',
    rejected: 'Transport system ne change accept nahi kiya. Delivery team check karegi.',
    prepaid: 'Prepaid mein badlein. Payment link transport system bhejega.',
    rto: 'Parcel sender ko wapas bhejein.',
    morning: 'subah', afternoon: 'dopahar', evening: 'shaam', on: 'ko'
  },
  hi: {
    unreachable: 'पिछली डिलीवरी में आपसे संपर्क नहीं हो पाया। किस दिन और समय फिर से कोशिश करें?',
    future: 'आपने बाद में डिलीवरी करने को कहा था। कौन सा दिन और समय ठीक रहेगा?',
    address: 'कूरियर को आपका पता नहीं मिला। मकान या फ्लैट नंबर, गली, पास की पहचान और पिनकोड भेजें।',
    refused: 'कूरियर के मुताबिक पार्सल लेने से मना किया गया था। क्या आप पार्सल लेना चाहते हैं या इसे वापस भेज दें?',
    cod: 'कूरियर नकद भुगतान नहीं ले पाया। क्या आप ऑनलाइन भुगतान करना चाहते हैं या नया समय चुनना चाहते हैं?',
    slot: 'दिन और समय बताइए: सुबह, दोपहर या शाम।',
    date: 'उस दिन डिलीवरी उपलब्ध नहीं है। आज से अगले तीन दिनों के भीतर का दिन चुनें। रविवार उपलब्ध नहीं है।',
    pincode: 'इस पिनकोड पर डिलीवरी उपलब्ध नहीं है। कृपया सही छह अंकों वाला पिनकोड भेजें।',
    confirm: 'कृपया इस बदलाव की पुष्टि करें:',
    success: 'आपका अनुरोध डिलीवरी सिस्टम में दर्ज हो गया है:',
    reminder: 'डिलीवरी के बारे में एक याद दिलाना है। मदद चाहिए तो यहीं जवाब दें।',
    stop: 'आपने संदेश बंद कर दिए हैं। हम आगे कोई संदेश नहीं भेजेंगे।',
    close: 'मैं यह चैट यहीं बंद कर रहा हूँ। मदद के लिए डिलीवरी सहायता टीम से संपर्क करें।',
    policy: 'मैं दोबारा डिलीवरी या वापसी में मदद कर सकता हूँ। रिफंड, छूट या मुफ्त डिलीवरी नहीं दे सकता।',
    redirect: 'मैं इस डिलीवरी में मदद कर सकता हूँ। नया समय, पता बदलने या भुगतान में मदद चाहिए?',
    pending: 'हम अभी देख रहे हैं कि डिलीवरी सिस्टम ने बदलाव स्वीकार किया है या नहीं।',
    rejected: 'डिलीवरी सिस्टम ने बदलाव स्वीकार नहीं किया। हमारी टीम इसकी जाँच करेगी।',
    prepaid: 'ऑनलाइन भुगतान चुनें। भुगतान लिंक डिलीवरी सिस्टम भेजेगा।',
    rto: 'पार्सल भेजने वाले के पास वापस भेजें।',
    morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम', on: 'को'
  },
  ta: {
    unreachable: 'கடந்த டெலிவரி முயற்சியில் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. எந்த நாள், எந்த நேரத்தில் மீண்டும் வரலாம்?',
    future: 'பிறகு டெலிவரி செய்யக் கேட்டிருந்தீர்கள். எந்த நாள், எந்த நேரம் வசதியாக இருக்கும்?',
    address: 'உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், தெரு, அடையாள இடம், பின்கோடு ஆகியவற்றை அனுப்புங்கள்.',
    refused: 'பார்சல் வேண்டாம் எனத் தெரிவித்ததாக டெலிவரி ஊழியர் கூறினார். பார்சல் வேண்டுமா அல்லது திருப்பி அனுப்பலாமா?',
    cod: 'ரொக்கப் பணம் செலுத்த முடியவில்லை. ஆன்லைனில் செலுத்த விரும்புகிறீர்களா அல்லது வேறு நேரம் வேண்டுமா?',
    slot: 'ஒரு நாளையும் நேரத்தையும் தேர்வு செய்யுங்கள்: காலை, மதியம் அல்லது மாலை.',
    date: 'அந்த நாளில் டெலிவரி கிடைக்காது. இன்று முதல் அடுத்த மூன்று நாட்களுக்குள் தேர்வு செய்யுங்கள். ஞாயிறு கிடையாது.',
    pincode: 'இந்த பின்கோடில் டெலிவரி இல்லை. செல்லுபடியாகும் ஆறு இலக்க பின்கோடை அனுப்புங்கள்.',
    confirm: 'இந்த மாற்றத்தை உறுதிப்படுத்துங்கள்:',
    success: 'உங்கள் கோரிக்கை டெலிவரி அமைப்பில் பதிவானது:',
    reminder: 'உங்கள் டெலிவரி குறித்த நினைவூட்டல். உதவி வேண்டுமானால் இங்கே பதிலளியுங்கள்.',
    stop: 'செய்திகள் நிறுத்தப்பட்டன. இனி உங்களுக்குச் செய்தி அனுப்பமாட்டோம்.',
    close: 'இந்த உரையாடலை இத்துடன் முடிக்கிறேன். உதவி தேவைப்பட்டால் டெலிவரி ஆதரவுக் குழுவை அணுகலாம்.',
    policy: 'மீண்டும் டெலிவரி செய்யவோ திருப்பி அனுப்பவோ உதவ முடியும். பணத்தைத் திருப்பித் தரவோ, தள்ளுபடியோ, இலவச டெலிவரியோ வழங்க முடியாது.',
    redirect: 'இந்த டெலிவரிக்கு உதவ முடியும். வேறு நேரம், முகவரி மாற்றம் அல்லது பணம் செலுத்த உதவி வேண்டுமா?',
    pending: 'டெலிவரி அமைப்பு மாற்றத்தை ஏற்றதா என்று சரிபார்த்துக் கொண்டிருக்கிறோம்.',
    rejected: 'டெலிவரி அமைப்பு மாற்றத்தை ஏற்கவில்லை. எங்கள் குழு சரிபார்க்கும்.',
    prepaid: 'முன்பணம் செலுத்தும் முறைக்கு மாற்றுங்கள். கட்டண இணைப்பை டெலிவரி அமைப்பு அனுப்பும்.',
    rto: 'பார்சலை அனுப்புநரிடம் திருப்பி அனுப்புங்கள்.',
    morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை', on: 'அன்று'
  }
};

export const reply = (language: Language, key: keyof typeof words.en) => words[language][key];

const openers: Record<Reason, keyof typeof words.en> = {
  CUSTOMER_NOT_REACHABLE: 'unreachable', ADDRESS_ISSUE: 'address', FUTURE_DELIVERY_REQUESTED: 'future',
  CUSTOMER_REFUSED: 'refused', COD_NOT_READY: 'cod'
};
export const opener = (language: Language, reason: Reason) => reply(language, openers[reason] ?? 'redirect');
export const slotLabel = (language: Language, slot: Slot) => reply(language, slot);
export function describe(language: Language, action: Action) {
  switch (action.kind) {
    case 'reattempt': return action.body.date + ' ' + reply(language, 'on') + ' ' + slotLabel(language, action.body.slot);
    case 'address': return [action.body.line1, action.body.landmark, action.body.city, action.body.pincode].join(', ');
    case 'payment-mode': return reply(language, 'prepaid');
    case 'rto': return reply(language, 'rto');
    case 'opt-out': return reply(language, 'stop');
  }
}

export function formalGreeting(language: Language) {
  return { en: 'Hello. ', hi: 'नमस्कार। ', hinglish: 'Namaste. ', ta: 'வணக்கம். ' }[language];
}
