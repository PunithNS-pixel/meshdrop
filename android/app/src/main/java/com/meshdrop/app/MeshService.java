package com.meshdrop.app;

import android.app.*;
import android.content.*;
import android.os.*;
import java.util.concurrent.*;

public final class MeshService extends Service {
    static volatile MeshEngine engine;
    static volatile String status="Starting peer…";
    static final String STOP="com.meshdrop.app.STOP";
    private final ExecutorService control=Executors.newSingleThreadExecutor();
    private volatile boolean stopping=false;
    private String activeConfig="";
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onCreate(){
        super.onCreate();
        NotificationManager nm=getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("meshdrop_peer","MeshDrop network",NotificationManager.IMPORTANCE_LOW));
    }
    private Notification notification(){
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,MeshService.class).setAction(STOP),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this,"meshdrop_peer")
            .setSmallIcon(R.drawable.ic_meshdrop).setContentTitle("MeshDrop is running")
            .setContentText("Local network synchronization · no cloud required")
            .setContentIntent(open).setOngoing(true)
            .addAction(new Notification.Action.Builder(null,"Stop peer",stop).build()).build();
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&STOP.equals(intent.getAction())){stopSelf();return START_NOT_STICKY;}
        startForeground(7,notification());
        SharedPreferences p=getSharedPreferences("meshdrop",MODE_PRIVATE);
        String room=p.getString("roomSecret",""),manual=p.getString("manualPeer",""),name=p.getString("displayName","");
        String config=room+"\u0000"+manual+"\u0000"+name;
        control.execute(()->{
            if(stopping||engine!=null&&config.equals(activeConfig))return;
            status="Starting peer…";
            MeshEngine old=engine;engine=null;
            if(old!=null)old.close();
            try{
                MeshEngine next=new MeshEngine(getApplicationContext(),room,manual,name);
                if(stopping){next.close();return;}
                engine=next;activeConfig=config;status="Peer ready";
            }catch(Exception e){status="Cannot start peer: "+(e.getMessage()==null?e.getClass().getSimpleName():e.getMessage());}
        });
        return START_NOT_STICKY;
    }
    @Override public void onDestroy(){
        stopping=true;
        MeshEngine old=engine;engine=null;if(old!=null)old.close();
        control.shutdownNow();status="Peer stopped";
        super.onDestroy();
    }
}
