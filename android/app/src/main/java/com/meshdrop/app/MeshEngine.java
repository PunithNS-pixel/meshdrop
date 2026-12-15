package com.meshdrop.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.wifi.WifiManager;
import android.util.AtomicFile;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

final class MeshEngine implements AutoCloseable {
    static final String PROTOCOL="meshdrop-lan-v1";
    static final int DISCOVERY_PORT=8798, PORT=8799, MAX_FRAME=16*1024*1024, MAX_FILE=131072;
    static final long MAX_AGE=24L*60*60*1000, PEER_AGE=30000;
    final MeshCrypto crypto;
    final String origin, name;
    final AtomicFile store;
    final Map<String,JSONObject> history=new LinkedHashMap<>();
    final ConcurrentHashMap<String,Target> targets=new ConcurrentHashMap<>();
    final ConcurrentHashMap<String,Long> successful=new ConcurrentHashMap<>();
    final Set<Socket> activeSockets=ConcurrentHashMap.newKeySet();
    final ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor();
    final ExecutorService writes=Executors.newSingleThreadExecutor();
    final ThreadPoolExecutor inbound=pool(2), outbound=pool(3);
    final ServerSocket server;
    volatile DatagramSocket discovery;
    volatile boolean closed=false;
    volatile long revision=0;
    volatile String warning="";
    WifiManager.MulticastLock multicast;
    static ThreadPoolExecutor pool(int n){return new ThreadPoolExecutor(n,n,0,TimeUnit.SECONDS,new ArrayBlockingQueue<>(12));}
    static class Target {
        final InetSocketAddress address;final boolean manual;
        volatile long seen=System.currentTimeMillis();volatile boolean busy=false;
        Target(InetSocketAddress a,boolean m){address=a;manual=m;}
    }
    MeshEngine(Context context,String secret,String manual,String displayName)throws Exception{
        SharedPreferences prefs=context.getSharedPreferences("meshdrop",Context.MODE_PRIVATE);
        crypto=new MeshCrypto(prefs,secret);origin="android-"+crypto.ownId;
        name=displayName.isEmpty()?"Phone-"+crypto.ownId.substring(0,4):displayName.substring(0,Math.min(100,displayName.length()));
        store=new AtomicFile(new File(context.getFilesDir(),"messages-v3-"+crypto.room+".bin"));
        try {
            JSONArray a=new JSONArray(new String(crypto.open(store.readFully()),StandardCharsets.UTF_8));
            for(int i=0;i<a.length();i++){JSONObject m=a.optJSONObject(i);if(valid(m)&&MeshCrypto.authentic(m))history.put(m.getString("id"),m);}
            trim();
        }catch(FileNotFoundException ignored){}
        if(!manual.trim().isEmpty())addManual(manual.trim());
        server=new ServerSocket();server.setReuseAddress(true);
        try{server.bind(new InetSocketAddress(PORT));}catch(Exception e){server.close();throw e;}
        try {
            WifiManager wifi=(WifiManager)context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if(wifi!=null){multicast=wifi.createMulticastLock("meshdrop-discovery");multicast.setReferenceCounted(false);multicast.acquire();}
            discovery=new DatagramSocket(null);discovery.setReuseAddress(true);discovery.setBroadcast(true);
            discovery.bind(new InetSocketAddress(DISCOVERY_PORT));discovery.setSoTimeout(1000);
        }catch(Exception e){warning="Automatic discovery unavailable. Add a peer IP in settings.";if(discovery!=null)discovery.close();discovery=null;}
        new Thread(this::acceptLoop,"meshdrop-tcp").start();
        if(discovery!=null)new Thread(this::discoverLoop,"meshdrop-udp").start();
        timer.scheduleWithFixedDelay(this::tick,0,5,TimeUnit.SECONDS);
    }
    void addManual(String raw)throws Exception {
        String[] parts=raw.split(":",-1);
        if(parts.length>2||!parts[0].matches("\\d{1,3}(\\.\\d{1,3}){3}"))throw new IllegalArgumentException("Use an IPv4 address, optionally :port");
        for(String n:parts[0].split("\\."))if(Integer.parseInt(n)>255)throw new IllegalArgumentException("Invalid IPv4 address");
        int p=parts.length==2?Integer.parseInt(parts[1]):PORT;
        if(p<1||p>65535)throw new IllegalArgumentException("Invalid port");
        InetSocketAddress a=new InetSocketAddress(parts[0],p);
        if(!localAddress(a.getAddress()))throw new IllegalArgumentException("Use a local-network IPv4 address");
        targets.put(a.getAddress().getHostAddress()+":"+p,new Target(a,true));
    }
    static boolean field(JSONObject m,String k,int max){return m.opt(k) instanceof String&&m.optString(k).length()<=max;}
    static boolean valid(JSONObject m){
        try {
            if(m==null||!field(m,"id",100)||m.getString("id").isEmpty()||!field(m,"sender",100)||!field(m,"text",8000)
                ||!field(m,"origin",120)||!field(m,"authorKey",512)||!field(m,"signature",128)
                ||!(m.opt("timestamp") instanceof Number))return false;
            long t=m.getLong("timestamp"),now=System.currentTimeMillis();
            if(t<=now-MAX_AGE||t>=now+60000)return false;
            String k=m.getString("kind");
            if(!Arrays.asList("chat","sos","file","receipt").contains(k))return false;
            if(k.equals("file")){
                JSONObject f=m.getJSONObject("file");
                if(!field(f,"name",200)||!field(f,"data",174764)||MeshCrypto.un64(f.getString("data")).length>MAX_FILE)return false;
            }
            if(k.equals("receipt")&&!field(m,"receiptFor",100))return false;
            if(m.has("direct")){
                if(!k.equals("chat"))return false;
                JSONObject d=m.getJSONObject("direct");
                if(!field(d,"recipient",64)||!d.getString("recipient").matches("[a-f0-9]{64}")||
                    !field(d,"senderKey",512)||!field(d,"recipientKey",512)||!field(d,"iv",24)||!field(d,"ciphertext",50000)
                    ||MeshCrypto.un64(d.getString("iv")).length!=12||MeshCrypto.un64(d.getString("ciphertext")).length<16)return false;
            }
            return MeshCrypto.bytes(MeshCrypto.json(m)).length<=262144;
        }catch(Exception e){return false;}
    }
    private synchronized void trim()throws JSONException{
        history.entrySet().removeIf(e->!valid(e.getValue()));
        long total=0;for(JSONObject m:history.values())total+=MeshCrypto.bytes(MeshCrypto.json(m)).length+1;
        while(history.size()>500||total>8L*1024*1024){
            String victim=null;
            for(Map.Entry<String,JSONObject> e:history.entrySet())if(!e.getValue().optString("kind").equals("sos")){victim=e.getKey();break;}
            if(victim==null)victim=history.keySet().iterator().next();
            total-=MeshCrypto.bytes(MeshCrypto.json(history.remove(victim))).length+1;
        }
    }
    private synchronized JSONArray snapshot()throws JSONException{
        JSONArray a=new JSONArray();
        for(JSONObject m:history.values())if(valid(m))a.put(m);
        return a;
    }
    private synchronized void persist()throws Exception{
        trim();
        byte[] raw=crypto.seal(MeshCrypto.bytes(MeshCrypto.json(snapshot())));
        FileOutputStream out=store.startWrite();
        try{out.write(raw);store.finishWrite(out);}catch(Exception e){store.failWrite(out);throw e;}
        revision++;
    }
    private JSONObject receipt(JSONObject m)throws Exception{
        JSONObject r=new JSONObject().put("id",MeshCrypto.hash(m.getString("id")+":"+origin)).put("sender",name)
            .put("text","Peer stored message").put("timestamp",System.currentTimeMillis()).put("kind","receipt")
            .put("receiptFor",m.getString("id")).put("origin",origin);
        crypto.sign(r);return r;
    }
    private synchronized void merge(JSONArray messages)throws Exception{
        if(closed)return;
        Map<String,JSONObject> old=new LinkedHashMap<>(history);
        boolean changed=false;
        for(int i=0;i<Math.min(500,messages.length());i++){
            JSONObject m=messages.optJSONObject(i);
            if(!valid(m)||history.containsKey(m.getString("id"))||!MeshCrypto.authentic(m))continue;
            history.put(m.getString("id"),m);changed=true;
            JSONObject d=m.optJSONObject("direct");
            if(!m.getString("kind").equals("receipt")&&!m.getString("origin").equals(origin)&&(d==null||crypto.ownId.equals(d.optString("recipient")))){
                JSONObject r=receipt(m);history.putIfAbsent(r.getString("id"),r);
            }
        }
        if(changed){try{persist();}catch(Exception e){history.clear();history.putAll(old);throw e;}}
    }
    void post(String text,boolean sos,JSONObject contact,JSONObject file,Consumer<String> completion){
        if(closed){completion.accept("Peer stopped");return;}
        try {writes.execute(()->{
            try{
                if(closed)throw new IllegalStateException("Peer stopped");
                String body=sos?"🚨 EMERGENCY: "+text:text;
                JSONObject m=new JSONObject().put("id",UUID.randomUUID().toString()).put("sender",name)
                    .put("text",body).put("timestamp",System.currentTimeMillis())
                    .put("kind",file!=null?"file":sos?"sos":"chat");
                if(file!=null)m.put("file",file);
                m.put("origin",origin);
                if(contact!=null&&!sos&&file==null)m.put("direct",crypto.encrypt(body,contact)).put("text","[Private message]");
                crypto.sign(m);
                if(!valid(m))throw new IllegalArgumentException("Message or file is too large");
                synchronized(this){
                    if(closed)throw new IllegalStateException("Peer stopped");
                    Map<String,JSONObject> old=new LinkedHashMap<>(history);history.put(m.getString("id"),m);
                    try{persist();}catch(Exception e){history.clear();history.putAll(old);throw e;}
                }
                completion.accept(null);
                try{timer.execute(this::tick);}catch(RejectedExecutionException ignored){}
            }catch(Exception e){completion.accept(e.getMessage()==null?"Could not save message":e.getMessage());}
        });}catch(RejectedExecutionException e){completion.accept("Peer stopped");}
    }
    synchronized List<JSONObject> visible(){
        List<JSONObject> out=new ArrayList<>();
        Set<String> acknowledged=new HashSet<>();
        for(JSONObject m:history.values())if(valid(m)&&m.optString("kind").equals("receipt")&&!origin.equals(m.optString("origin")))acknowledged.add(m.optString("receiptFor"));
        for(JSONObject m:history.values()){
            if(!valid(m)||m.optString("kind").equals("receipt"))continue;
            try{
                String text=crypto.visible(m);if(text==null)continue;
                JSONObject v=new JSONObject(MeshCrypto.json(m));v.put("text",text);
                v.put("mine",crypto.signPublic.equals(m.optString("authorKey")));
                v.put("acknowledged",acknowledged.contains(m.optString("id")));
                out.add(v);
            }catch(Exception ignored){}
        }
        out.sort(Comparator.comparingLong(m->m.optLong("timestamp")));
        return out;
    }
    int peerCount(){
        long now=System.currentTimeMillis();
        successful.entrySet().removeIf(e->now-e.getValue()>PEER_AGE);
        return successful.size();
    }
    String localAddresses(){
        List<String> list=new ArrayList<>();
        try{for(NetworkInterface n:Collections.list(NetworkInterface.getNetworkInterfaces())){
            if(!n.isUp()||n.isLoopback())continue;
            for(InetAddress a:Collections.list(n.getInetAddresses()))if(a instanceof Inet4Address&&!a.isLoopbackAddress())list.add(a.getHostAddress());
        }}catch(Exception ignored){}
        return list.isEmpty()?"No LAN IPv4 address":String.join(", ",list);
    }
    JSONObject packet(boolean includeMessages)throws Exception{
        JSONObject p=new JSONObject().put("protocol",PROTOCOL).put("room",crypto.room).put("node",crypto.ownId).put("port",PORT);
        if(includeMessages)p.put("messages",snapshot());
        return p;
    }
    String verifyPacket(JSONObject p)throws Exception{
        if(!PROTOCOL.equals(p.getString("protocol"))||!crypto.room.equals(p.getString("room")))throw new IOException("Room or protocol mismatch");
        String id=p.getString("node");
        if(!id.matches("[a-f0-9]{64}")||id.equals(crypto.ownId))throw new IOException("Invalid or own peer");
        return id;
    }
    static boolean localAddress(InetAddress a){return a instanceof Inet4Address&&(a.isSiteLocalAddress()||a.isLinkLocalAddress()||a.isLoopbackAddress());}
    void addTarget(InetAddress address,int port){
        if(!localAddress(address)||port<1||port>65535||closed)return;
        String key=address.getHostAddress()+":"+port;
        Target existing=targets.get(key);
        if(existing!=null){existing.seen=System.currentTimeMillis();return;}
        if(targets.size()<16)targets.putIfAbsent(key,new Target(new InetSocketAddress(address,port),false));
    }
    void discoverLoop(){
        byte[] buf=new byte[2048];
        while(!closed&&discovery!=null){
            try{
                DatagramPacket dat=new DatagramPacket(buf,buf.length);discovery.receive(dat);
                JSONObject p=new JSONObject(new String(dat.getData(),dat.getOffset(),dat.getLength(),StandardCharsets.UTF_8));
                verifyPacket(p);addTarget(dat.getAddress(),p.getInt("port"));
            }catch(SocketTimeoutException ignored){}catch(Exception ignored){}
        }
    }
    void announce(){
        DatagramSocket d=discovery;if(d==null||d.isClosed())return;
        try{
            byte[] raw=MeshCrypto.bytes(MeshCrypto.json(packet(false)));
            Set<InetAddress> addresses=new HashSet<>();
            addresses.add(InetAddress.getByName("255.255.255.255"));
            for(NetworkInterface n:Collections.list(NetworkInterface.getNetworkInterfaces())){
                if(!n.isUp()||n.isLoopback())continue;
                for(InterfaceAddress a:n.getInterfaceAddresses())if(a.getBroadcast()!=null)addresses.add(a.getBroadcast());
            }
            for(InetAddress a:addresses)try{d.send(new DatagramPacket(raw,raw.length,a,DISCOVERY_PORT));}catch(IOException ignored){}
        }catch(Exception ignored){}
    }
    ScheduledFuture<?> deadline(Socket s){
        activeSockets.add(s);
        return timer.schedule(()->{try{s.close();}catch(IOException ignored){}},15,TimeUnit.SECONDS);
    }
    void markPeer(String id){if(successful.size()<64||successful.containsKey(id))successful.put(id,System.currentTimeMillis());}
    void tick(){
        if(closed)return;
        peerCount();
        announce();
        long now=System.currentTimeMillis();
        targets.entrySet().removeIf(e->!e.getValue().manual&&now-e.getValue().seen>45000);
        for(Target t:targets.values()){
            if(t.busy)continue;t.busy=true;
            try{outbound.execute(()->{
                Socket s=new Socket();ScheduledFuture<?> alarm=null;
                try(Socket socket=s){
                    alarm=deadline(socket);socket.connect(t.address,3000);socket.setSoTimeout(8000);
                    sendPacket(socket,packet(true));
                    JSONObject p=readPacket(socket);String node=verifyPacket(p);merge(p.getJSONArray("messages"));markPeer(node);
                }catch(Exception ignored){}finally{if(alarm!=null)alarm.cancel(false);activeSockets.remove(s);t.busy=false;}
            });}catch(RejectedExecutionException e){t.busy=false;}
        }
    }
    void acceptLoop(){
        while(!closed){
            try{
                Socket s=server.accept();if(!localAddress(s.getInetAddress())||closed){s.close();continue;}s.setSoTimeout(8000);
                ScheduledFuture<?> alarm;
                try{alarm=deadline(s);}catch(RejectedExecutionException e){activeSockets.remove(s);s.close();continue;}
                try{inbound.execute(()->{
                    try(Socket socket=s){
                        JSONObject p=readPacket(socket);String node=verifyPacket(p);merge(p.getJSONArray("messages"));
                        sendPacket(socket,packet(true));markPeer(node);
                        addTarget(socket.getInetAddress(),p.getInt("port"));
                    }catch(Exception ignored){}finally{alarm.cancel(false);activeSockets.remove(s);}
                });}catch(RejectedExecutionException e){alarm.cancel(false);activeSockets.remove(s);s.close();}
            }catch(IOException e){if(!closed)warning="Peer listener unavailable";}
        }
    }
    void sendPacket(Socket s,JSONObject packet)throws Exception{
        byte[] raw=crypto.seal(MeshCrypto.bytes(MeshCrypto.json(packet)));
        if(raw.length<1||raw.length>MAX_FRAME)throw new IOException("Frame too large");
        DataOutputStream out=new DataOutputStream(s.getOutputStream());out.writeInt(raw.length);out.write(raw);out.flush();
    }
    JSONObject readPacket(Socket s)throws Exception{
        DataInputStream in=new DataInputStream(s.getInputStream());int len=in.readInt();
        if(len<1||len>MAX_FRAME)throw new IOException("Invalid frame size");
        byte[] raw=new byte[len];in.readFully(raw);
        return new JSONObject(new String(crypto.open(raw),StandardCharsets.UTF_8));
    }
    @Override public synchronized void close(){
        closed=true;
        timer.shutdownNow();writes.shutdown();inbound.shutdownNow();outbound.shutdownNow();
        for(Socket s:activeSockets)try{s.close();}catch(IOException ignored){}
        activeSockets.clear();
        try{server.close();}catch(IOException ignored){}
        if(discovery!=null)discovery.close();
        if(multicast!=null&&multicast.isHeld())try{multicast.release();}catch(Exception ignored){}
    }
}
