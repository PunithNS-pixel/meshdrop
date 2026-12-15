package com.meshdrop.app;

import android.content.SharedPreferences;
import org.json.*;
import org.bouncycastle.crypto.digests.SHA256Digest;
import org.bouncycastle.crypto.generators.HKDFBytesGenerator;
import org.bouncycastle.crypto.generators.SCrypt;
import org.bouncycastle.crypto.params.*;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.bouncycastle.crypto.util.PublicKeyFactory;
import org.bouncycastle.crypto.util.SubjectPublicKeyInfoFactory;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class MeshCrypto {
    static final SecureRandom RANDOM = new SecureRandom();
    final Ed25519PrivateKeyParameters signing;
    final X25519PrivateKeyParameters boxing;
    final String signPublic, boxPublic, ownId;
    final byte[] roomKey;
    final String room;
    MeshCrypto(SharedPreferences prefs, String secret) throws Exception {
        String s = prefs.getString("signSeed", null), b = prefs.getString("boxSeed", null);
        if (s == null || b == null) {
            signing = new Ed25519PrivateKeyParameters(RANDOM);
            boxing = new X25519PrivateKeyParameters(RANDOM);
            if (!prefs.edit().putString("signSeed", b64(signing.getEncoded())).putString("boxSeed", b64(boxing.getEncoded())).commit())
                throw new IllegalStateException("Cannot save identity");
        } else {
            signing = new Ed25519PrivateKeyParameters(un64(s), 0);
            boxing = new X25519PrivateKeyParameters(un64(b), 0);
        }
        signPublic = pem(signing.generatePublicKey());
        boxPublic = pem(boxing.generatePublicKey());
        ownId = hash(signPublic);
        if (!secret.isEmpty() && secret.length() < 16) throw new IllegalArgumentException("Room secret must have at least 16 characters");
        roomKey = secret.isEmpty() ? null : SCrypt.generate(bytes(secret), bytes("meshdrop-room-v2"), 16384, 8, 1, 32);
        room = roomKey == null ? "public" : hex(MessageDigest.getInstance("SHA-256").digest(roomKey)).substring(0,32);
    }
    static byte[] bytes(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    static String b64(byte[] b) { return Base64.getEncoder().encodeToString(b); }
    static byte[] un64(String s) { return Base64.getDecoder().decode(s); }
    static String hex(byte[] a) {
        char[] alphabet = "0123456789abcdef".toCharArray(), out = new char[a.length*2];
        for(int i=0;i<a.length;i++){out[2*i]=alphabet[(a[i]&255)>>>4];out[2*i+1]=alphabet[a[i]&15];}
        return new String(out);
    }
    static String hash(String s) throws Exception { return hex(MessageDigest.getInstance("SHA-256").digest(bytes(s))); }
    static String pem(AsymmetricKeyParameter k) throws Exception {
        return "-----BEGIN PUBLIC KEY-----\n"+b64(SubjectPublicKeyInfoFactory.createSubjectPublicKeyInfo(k).getEncoded())+"\n-----END PUBLIC KEY-----\n";
    }
    static AsymmetricKeyParameter readPem(String s) throws Exception {
        if(s.length()>512)throw new IllegalArgumentException("Invalid public key");
        return PublicKeyFactory.createKey(un64(s.replace("-----BEGIN PUBLIC KEY-----","").replace("-----END PUBLIC KEY-----","").replaceAll("\\s","")));
    }
    JSONObject card() throws JSONException { return new JSONObject().put("signPublic",signPublic).put("boxPublic",boxPublic); }
    static void checkCard(JSONObject c) throws Exception {
        if(!(readPem(c.getString("signPublic")) instanceof Ed25519PublicKeyParameters)
            || !(readPem(c.getString("boxPublic")) instanceof X25519PublicKeyParameters))
            throw new IllegalArgumentException("Invalid contact card");
    }
    // Match Node JSON.stringify for the signed v3 message schema (field insertion order and UTF-16 escaping).
    static String quote(String s) {
        StringBuilder out=new StringBuilder("\"");
        for(int i=0;i<s.length();i++){
            char c=s.charAt(i);
            switch(c){
                case '"':out.append("\\\"");break;
                case '\\':out.append("\\\\");break;
                case '\b':out.append("\\b");break;
                case '\f':out.append("\\f");break;
                case '\n':out.append("\\n");break;
                case '\r':out.append("\\r");break;
                case '\t':out.append("\\t");break;
                default:
                    if(c<32 || (Character.isHighSurrogate(c) && (i+1==s.length()||!Character.isLowSurrogate(s.charAt(i+1)))) ||
                        (Character.isLowSurrogate(c)&&(i==0||!Character.isHighSurrogate(s.charAt(i-1)))))
                        out.append(String.format(Locale.ROOT,"\\u%04x",(int)c));
                    else out.append(c);
            }
        }
        return out.append('"').toString();
    }
    static String json(Object o) throws JSONException {
        if(o==null||o==JSONObject.NULL)return "null";
        if(o instanceof String)return quote((String)o);
        if(o instanceof Boolean||o instanceof Number)return o.toString();
        StringBuilder s=new StringBuilder();
        if(o instanceof JSONObject){
            JSONObject j=(JSONObject)o;s.append('{');
            Iterator<String> keys=j.keys();boolean first=true;
            while(keys.hasNext()){String k=keys.next();if(!first)s.append(',');first=false;s.append(quote(k)).append(':').append(json(j.get(k)));}
            return s.append('}').toString();
        }
        if(o instanceof JSONArray){
            JSONArray a=(JSONArray)o;s.append('[');
            for(int i=0;i<a.length();i++){if(i>0)s.append(',');s.append(json(a.get(i)));}
            return s.append(']').toString();
        }
        throw new JSONException("Unsupported JSON value");
    }
    static byte[] signedBytes(JSONObject m) throws JSONException {
        JSONObject copy=new JSONObject();
        Iterator<String> keys=m.keys();
        while(keys.hasNext()){String k=keys.next();if(!k.equals("signature"))copy.put(k,m.get(k));}
        return bytes(json(copy));
    }
    void sign(JSONObject m) throws Exception {
        m.put("authorKey",signPublic);
        Ed25519Signer s=new Ed25519Signer();s.init(true,signing);
        byte[] data=signedBytes(m);s.update(data,0,data.length);m.put("signature",b64(s.generateSignature()));
    }
    static boolean authentic(JSONObject m) {
        try{
            byte[] sig=un64(m.getString("signature"));if(sig.length!=64)return false;
            AsymmetricKeyParameter k=readPem(m.getString("authorKey"));
            if(!(k instanceof Ed25519PublicKeyParameters))return false;
            Ed25519Signer s=new Ed25519Signer();s.init(false,k);byte[] data=signedBytes(m);s.update(data,0,data.length);
            return s.verifySignature(sig);
        }catch(Exception e){return false;}
    }
    static byte[] random(int n){byte[] out=new byte[n];RANDOM.nextBytes(out);return out;}
    static byte[] aes(boolean encrypt,byte[] key,byte[] iv,byte[] data)throws Exception {
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
        c.init(encrypt?Cipher.ENCRYPT_MODE:Cipher.DECRYPT_MODE,new SecretKeySpec(key,"AES"),new GCMParameterSpec(128,iv));
        return c.doFinal(data);
    }
    byte[] seal(byte[] raw)throws Exception{
        if(roomKey==null)return raw;
        byte[] iv=random(12),encrypted=aes(true,roomKey,iv,raw),out=new byte[iv.length+encrypted.length];
        System.arraycopy(iv,0,out,0,12);System.arraycopy(encrypted,0,out,12,encrypted.length);return out;
    }
    byte[] open(byte[] raw)throws Exception{
        if(roomKey==null)return raw;
        if(raw.length<28)throw new IllegalArgumentException("Invalid frame");
        return aes(false,roomKey,Arrays.copyOf(raw,12),Arrays.copyOfRange(raw,12,raw.length));
    }
    private byte[] directKey(String publicKey,byte[] iv)throws Exception{
        byte[] shared=new byte[32];boxing.generateSecret((X25519PublicKeyParameters)readPem(publicKey),shared,0);
        HKDFBytesGenerator h=new HKDFBytesGenerator(new SHA256Digest());
        h.init(new HKDFParameters(shared,iv,bytes("meshdrop-private-v1")));
        byte[] key=new byte[32];h.generateBytes(key,0,key.length);Arrays.fill(shared,(byte)0);return key;
    }
    JSONObject encrypt(String text,JSONObject contact)throws Exception{
        checkCard(contact);
        byte[] iv=random(12);
        String receiver=contact.getString("boxPublic");
        return new JSONObject().put("recipient",hash(contact.getString("signPublic"))).put("senderKey",boxPublic)
            .put("recipientKey",receiver).put("iv",b64(iv)).put("ciphertext",b64(aes(true,directKey(receiver,iv),iv,bytes(text))));
    }
    String visible(JSONObject m)throws Exception{
        JSONObject d=m.optJSONObject("direct");if(d==null)return m.getString("text");
        boolean recipient=ownId.equals(d.getString("recipient"));
        if(!recipient&&!boxPublic.equals(d.getString("senderKey")))return null;
        byte[] iv=un64(d.getString("iv"));if(iv.length!=12)return null;
        String other=d.getString(recipient?"senderKey":"recipientKey");
        return new String(aes(false,directKey(other,iv),iv,un64(d.getString("ciphertext"))),StandardCharsets.UTF_8);
    }
}
