package com.meshdrop.app;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.provider.OpenableColumns;
import android.text.InputFilter;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import org.json.JSONObject;
import java.io.*;
import java.text.DateFormat;
import java.util.*;
import java.util.concurrent.*;

public final class MainActivity extends Activity {
    private static final int BG=0xff090d14, PANEL=0xff111b28, BUBBLE=0xff182638,
        ACCENT=0xff8bf0d2, TEXT=0xffe8edf5, MUTED=0xff9aabbe, RED=0xffffa6a0;
    private static final int PICK=41,SAVE=42;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private final ExecutorService work=Executors.newSingleThreadExecutor();
    private TextView status, roomLabel, mode;
    private LinearLayout root, messageList;
    private ScrollView scroll;
    private EditText draft;
    private Button send;
    private SharedPreferences prefs;
    private JSONObject contact;
    private byte[] pendingDownload;
    private MeshEngine renderedEngine;
    private long renderedRevision=-1;
    private boolean snapshotPending, sending, destroyed;
    private final Runnable refresh=new Runnable(){public void run(){if(!destroyed){refreshUi();handler.postDelayed(this,1000);}}};

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        prefs=getSharedPreferences("meshdrop",MODE_PRIVATE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        buildUi();
        startPeer();
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},9);
        handler.post(refresh);
    }
    private int dp(float x){return (int)(getResources().getDisplayMetrics().density*x+.5f);}
    private GradientDrawable bg(int color,int radius){
        GradientDrawable d=new GradientDrawable();d.setColor(color);d.setCornerRadius(dp(radius));return d;
    }
    private TextView text(String value,int size,int color,boolean bold){
        TextView t=new TextView(this);t.setText(value);t.setTextSize(size);t.setTextColor(color);
        if(bold)t.setTypeface(Typeface.DEFAULT,Typeface.BOLD);return t;
    }
    private LinearLayout column(){LinearLayout l=new LinearLayout(this);l.setOrientation(LinearLayout.VERTICAL);return l;}
    private LinearLayout row(){LinearLayout l=new LinearLayout(this);l.setOrientation(LinearLayout.HORIZONTAL);l.setGravity(Gravity.CENTER_VERTICAL);return l;}
    private Button button(String label,int fill,int color,Runnable action){
        Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setTextColor(color);b.setTextSize(13);
        b.setMinWidth(0);b.setMinimumWidth(0);b.setMinHeight(dp(44));b.setPadding(dp(12),dp(4),dp(12),dp(4));
        b.setBackground(bg(fill,12));b.setOnClickListener(v->action.run());return b;
    }
    private void addButton(LinearLayout l,Button b){
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-2,dp(44));p.leftMargin=dp(6);l.addView(b,p);
    }
    private void line(LinearLayout l){View v=new View(this);v.setBackgroundColor(0xff263244);l.addView(v,new LinearLayout.LayoutParams(-1,dp(1)));}
    private void buildUi(){
        root=column();root.setBackgroundColor(BG);setContentView(root);
        root.setOnApplyWindowInsetsListener((view,insets)->{
            int left,right,top,bottom;
            if(Build.VERSION.SDK_INT>=30){
                android.graphics.Insets system=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
                android.graphics.Insets ime=insets.getInsets(WindowInsets.Type.ime());
                left=system.left;right=system.right;top=system.top;bottom=Math.max(system.bottom,ime.bottom);
            }else{left=insets.getSystemWindowInsetLeft();right=insets.getSystemWindowInsetRight();top=insets.getSystemWindowInsetTop();bottom=insets.getSystemWindowInsetBottom();}
            view.setPadding(left,top,right,bottom);return insets;
        });
        LinearLayout header=row();header.setPadding(dp(16),dp(12),dp(12),dp(12));root.addView(header);
        TextView mark=text("M",22,ACCENT,true);mark.setGravity(Gravity.CENTER);mark.setBackground(bg(0xff173c43,13));
        header.addView(mark,new LinearLayout.LayoutParams(dp(44),dp(44)));
        LinearLayout title=column();title.setPadding(dp(12),0,0,0);header.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        title.addView(text("MESHDROP",19,TEXT,true));status=text("Starting local peer…",12,MUTED,false);title.addView(status);
        addButton(header,button("Settings",PANEL,TEXT,this::settings));
        line(root);
        LinearLayout channel=row();channel.setPadding(dp(16),dp(10),dp(12),dp(10));channel.setBackgroundColor(PANEL);root.addView(channel);
        LinearLayout labels=column();channel.addView(labels,new LinearLayout.LayoutParams(0,-2,1));
        labels.addView(text("Emergency channel",15,TEXT,true));roomLabel=text("Public room",12,MUTED,false);labels.addView(roomLabel);
        addButton(channel,button("Contacts",0xff243548,ACCENT,this::contacts));
        mode=text("Broadcast · visible to room members",12,MUTED,false);mode.setPadding(dp(16),dp(10),dp(16),dp(8));root.addView(mode);
        scroll=new ScrollView(this);scroll.setFillViewport(true);
        messageList=column();messageList.setPadding(dp(14),dp(6),dp(14),dp(12));scroll.addView(messageList,new ScrollView.LayoutParams(-1,-2));
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        line(root);
        LinearLayout compose=row();compose.setPadding(dp(10),dp(8),dp(10),dp(8));root.addView(compose);
        addButton(compose,button("+ File",PANEL,ACCENT,this::pickFile));
        draft=new EditText(this);draft.setHint("Write a message…");draft.setHintTextColor(MUTED);draft.setTextColor(TEXT);draft.setTextSize(15);
        draft.setBackground(bg(PANEL,14));draft.setPadding(dp(12),dp(10),dp(12),dp(10));
        draft.setFilters(new InputFilter[]{new InputFilter.LengthFilter(7900)});draft.setMaxLines(4);
        draft.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        draft.setImeOptions(EditorInfo.IME_ACTION_SEND);
        LinearLayout.LayoutParams input=new LinearLayout.LayoutParams(0,-2,1);input.leftMargin=dp(6);compose.addView(draft,input);
        send=button("Send",ACCENT,0xff0a211c,()->sendText(false));addButton(compose,send);
        LinearLayout footer=row();footer.setPadding(dp(16),0,dp(12),dp(9));root.addView(footer);
        TextView note=text("Local-network prototype · not an emergency service",10,MUTED,false);footer.addView(note,new LinearLayout.LayoutParams(0,-2,1));
        addButton(footer,button("SOS alert",0xff381c20,RED,()->{
            if(draft.getText().toString().trim().isEmpty()){toast("Enter your alert message first");return;}
            new AlertDialog.Builder(this).setTitle("Send SOS broadcast?")
                .setMessage("This sends your message to the room, not to emergency services.").setNegativeButton("Cancel",null)
                .setPositiveButton("Send alert",(d,w)->sendText(true)).show();
        }));
        empty();
    }
    private void empty(){
        messageList.removeAllViews();
        TextView h=text("Your channel is ready",18,TEXT,true);h.setGravity(Gravity.CENTER);
        h.setPadding(dp(8),dp(36),dp(8),dp(8));messageList.addView(h);
        TextView n=text("Connect devices to the same Wi-Fi or hotspot. Messages are saved locally and synchronized when a peer is reachable.",13,MUTED,false);
        n.setGravity(Gravity.CENTER);n.setPadding(dp(20),0,dp(20),dp(20));messageList.addView(n);
    }
    private void startPeer(){
        try{startForegroundService(new Intent(this,MeshService.class));}
        catch(Exception e){toast("Cannot start peer: "+e.getMessage());}
    }
    private void refreshUi(){
        MeshEngine e=MeshService.engine;
        if(e==null){
            status.setText(MeshService.status);status.setTextColor(MUTED);send.setEnabled(false);
            if(renderedEngine!=null){renderedEngine=null;renderedRevision=-1;empty();}
            return;
        }
        int count=e.peerCount();
        status.setText(count==0?"Peer ready · no recent links":count+" recently synced "+(count==1?"peer":"peers"));
        status.setTextColor(count>0?ACCENT:MUTED);
        roomLabel.setText(e.crypto.roomKey==null?"Public room · not encrypted":"Protected room · AES-GCM");
        if(!e.warning.isEmpty())roomLabel.setText(roomLabel.getText()+" · discovery limited");
        send.setEnabled(!sending);
        long revision=e.revision;
        if(!snapshotPending&&(renderedEngine!=e||renderedRevision!=revision)){
            snapshotPending=true;
            try{work.execute(()->{
                List<JSONObject> list=e.visible();
                runOnUiThread(()->{
                    snapshotPending=false;
                    if(destroyed||MeshService.engine!=e)return;
                    renderedEngine=e;renderedRevision=revision;render(list);
                });
            });}catch(RejectedExecutionException ignored){snapshotPending=false;}
        }
    }
    private void render(List<JSONObject> list){
        boolean follow=messageList.getChildCount()==0||scroll.getScrollY()+scroll.getHeight()>=messageList.getHeight()-dp(80);
        if(list.isEmpty()){empty();return;}
        messageList.removeAllViews();
        for(JSONObject m:list){
            boolean mine=m.optBoolean("mine"),sos=m.optString("kind").equals("sos"),direct=m.has("direct");
            LinearLayout bubble=column();bubble.setPadding(dp(13),dp(10),dp(13),dp(11));
            bubble.setBackground(bg(sos?0xff381c20:mine?0xff173c43:BUBBLE,14));
            int width=Math.min(dp(410),Math.max(dp(180),(int)(getResources().getDisplayMetrics().widthPixels*.82)));
            LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(width,-2);bp.gravity=mine?Gravity.END:Gravity.START;bp.bottomMargin=dp(10);
            messageList.addView(bubble,bp);
            String sender=mine?"You":m.optString("sender");
            if(!mine)try{sender+=" · "+MeshCrypto.hash(m.optString("authorKey")).substring(0,6);}catch(Exception ignored){}
            String time=DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(m.optLong("timestamp")));
            bubble.addView(text(sender+"  ·  "+time+(direct?"  ·  Private":""),11,ACCENT,true));
            TextView body=text(m.optString("text"),15,sos?RED:TEXT,false);body.setPadding(0,dp(6),0,dp(3));body.setTextIsSelectable(true);bubble.addView(body);
            JSONObject file=m.optJSONObject("file");
            if(file!=null){
                Button save=button("Save attachment",PANEL,ACCENT,()->saveFile(file));bubble.addView(save,new LinearLayout.LayoutParams(-2,dp(44)));
            }
            if(mine){TextView a=text(m.optBoolean("acknowledged")?"Remote peer reports stored":"Saved locally · remote receipt unconfirmed",10,MUTED,false);bubble.addView(a);}
        }
        if(follow)scroll.post(()->scroll.fullScroll(View.FOCUS_DOWN));
    }
    private void sendText(boolean sos){
        MeshEngine e=MeshService.engine;if(e==null){toast("Start the peer first");return;}
        String value=draft.getText().toString().trim();if(value.isEmpty()||sending)return;
        sending=true;send.setEnabled(false);
        e.post(value,sos,sos?null:contact,null,error->runOnUiThread(()->{
            if(destroyed)return;sending=false;send.setEnabled(true);
            if(error!=null){toast(error);return;}
            if(draft.getText().toString().trim().equals(value))draft.setText("");
            refreshUi();
        }));
    }
    private EditText field(String value,String hint,int max){
        EditText e=new EditText(this);e.setText(value);e.setHint(hint);e.setTextColor(TEXT);e.setHintTextColor(MUTED);
        e.setTextSize(15);e.setFilters(new InputFilter[]{new InputFilter.LengthFilter(max)});return e;
    }
    private void settings(){
        MeshEngine e=MeshService.engine;
        ScrollView s=new ScrollView(this);LinearLayout form=column();form.setPadding(dp(20),dp(10),dp(20),dp(10));s.addView(form);
        form.addView(text("Device name",12,MUTED,true));
        EditText name=field(prefs.getString("displayName",""),"Phone name",100);name.setSingleLine(true);form.addView(name);
        form.addView(text("Room secret (optional)",12,MUTED,true));
        EditText secret=field(prefs.getString("roomSecret",""),"Empty = public room",128);
        secret.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);form.addView(secret);
        Button generate=button("Generate secure room code",PANEL,ACCENT,()->secret.setText(MeshCrypto.hex(MeshCrypto.random(32))));
        form.addView(generate);
        form.addView(text("Use the same code on each device. Empty means public, without confidentiality.",12,MUTED,false));
        form.addView(text("Manual peer IP (optional)",12,MUTED,true));
        EditText manual=field(prefs.getString("manualPeer",""),"192.168.1.20:8799",64);manual.setSingleLine(true);form.addView(manual);
        form.addView(text("This device: "+(e==null?"Peer not running":e.localAddresses())+"\nLAN TCP 8799 · discovery UDP 8798",12,MUTED,false));
        if(e!=null&&!e.warning.isEmpty())form.addView(text(e.warning,12,RED,false));
        AlertDialog d=new AlertDialog.Builder(this).setTitle("Network settings").setView(s)
            .setNegativeButton("Cancel",null).setNeutralButton("Stop peer",(dialog,w)->{stopService(new Intent(this,MeshService.class));})
            .setPositiveButton("Save & start",null).create();
        d.setOnShowListener(dialog->d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String key=secret.getText().toString().trim(),ip=manual.getText().toString().trim();
            if(!key.isEmpty()&&key.length()<16){secret.setError("At least 16 characters");return;}
            if(!ip.isEmpty()){
                try{
                    String[] p=ip.split(":",-1);
                    if(p.length>2||!p[0].matches("\\d{1,3}(\\.\\d{1,3}){3}"))throw new Exception();
                    for(String n:p[0].split("\\."))if(Integer.parseInt(n)>255)throw new Exception();
                    if(p.length==2&&(Integer.parseInt(p[1])<1||Integer.parseInt(p[1])>65535))throw new Exception();
                }catch(Exception ex){manual.setError("Use IPv4, optionally :port");return;}
            }
            prefs.edit().putString("displayName",name.getText().toString().trim()).putString("roomSecret",key).putString("manualPeer",ip).apply();
            d.dismiss();startPeer();
        }));
        d.show();
    }
    private void contacts(){
        MeshEngine e=MeshService.engine;if(e==null){toast("Start the peer first");return;}
        LinearLayout form=column();form.setPadding(dp(20),dp(8),dp(20),dp(8));
        form.addView(text("Exchange contact cards in person or over a trusted channel. Verify fingerprints before sending private messages.",13,MUTED,false));
        form.addView(button("Copy my public contact card",PANEL,ACCENT,()->{
            try{ClipboardManager cb=(ClipboardManager)getSystemService(CLIPBOARD_SERVICE);cb.setPrimaryClip(ClipData.newPlainText("MeshDrop public contact",e.crypto.card().toString()));toast("Public contact card copied");}
            catch(Exception ex){toast("Could not copy contact");}
        }));
        try{form.addView(text("Signing fingerprint:\n"+e.crypto.ownId+"\nEncryption fingerprint:\n"+MeshCrypto.hash(e.crypto.boxPublic),11,MUTED,false));}catch(Exception ignored){}
        EditText card=field(contact==null?"":contact.toString(),"Paste recipient contact card",4096);card.setMinLines(3);card.setMaxLines(6);form.addView(card);
        AlertDialog d=new AlertDialog.Builder(this).setTitle("Private chat").setView(form)
            .setNegativeButton("Cancel",null).setNeutralButton("Broadcast",(di,w)->{contact=null;mode.setText("Broadcast · visible to room members");})
            .setPositiveButton("Use contact",null).create();
        d.setOnShowListener(di->d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            try{
                JSONObject c=new JSONObject(card.getText().toString().trim());MeshCrypto.checkCard(c);
                String id=MeshCrypto.hash(c.getString("signPublic"));
                new AlertDialog.Builder(this).setTitle("Verify recipient fingerprint")
                    .setMessage("Signing: "+id+"\n\nEncryption: "+MeshCrypto.hash(c.getString("boxPublic"))+"\n\nVerify both fingerprints with the recipient.").setNegativeButton("Cancel",null)
                    .setPositiveButton("Verified",(x,y)->{contact=c;mode.setText("Private chat · "+id.substring(0,10));d.dismiss();}).show();
            }catch(Exception ex){card.setError("Invalid contact card");}
        }));
        d.show();
    }
    private void pickFile(){
        if(MeshService.engine==null){toast("Start the peer first");return;}
        Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT);i.setType("*/*");i.addCategory(Intent.CATEGORY_OPENABLE);startActivityForResult(i,PICK);
    }
    private void saveFile(JSONObject file){
        try{
            pendingDownload=MeshCrypto.un64(file.getString("data"));
            if(pendingDownload.length>MeshEngine.MAX_FILE)throw new IOException("File too large");
            Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT);i.setType("application/octet-stream");i.addCategory(Intent.CATEGORY_OPENABLE);
            i.putExtra(Intent.EXTRA_TITLE,file.getString("name").replaceAll("[/\\\\]","_"));startActivityForResult(i,SAVE);
        }catch(Exception e){pendingDownload=null;toast("Invalid attachment");}
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(result!=RESULT_OK||data==null||data.getData()==null){if(request==SAVE)pendingDownload=null;return;}
        Uri uri=data.getData();
        if(request==PICK){
            MeshEngine selected=MeshService.engine;if(selected==null)return;
            work.execute(()->{
                try{
                    String name="attachment";
                    try(Cursor c=getContentResolver().query(uri,null,null,null,null)){
                        if(c!=null&&c.moveToFirst()){int index=c.getColumnIndex(OpenableColumns.DISPLAY_NAME);if(index>=0&&c.getString(index)!=null)name=c.getString(index);}
                    }
                    name=name.substring(0,Math.min(200,name.length()));
                    byte[] bytes;
                    try(InputStream in=getContentResolver().openInputStream(uri);ByteArrayOutputStream out=new ByteArrayOutputStream()){
                        if(in==null)throw new IOException("Cannot open file");
                        byte[] buf=new byte[4096];int n;
                        while((n=in.read(buf))!=-1){if(out.size()+n>MeshEngine.MAX_FILE)throw new IOException("Maximum file size is 128 KiB");out.write(buf,0,n);}
                        bytes=out.toByteArray();
                    }
                    if(MeshService.engine!=selected)throw new IOException("Room changed; select file again");
                    JSONObject f=new JSONObject().put("name",name).put("data",MeshCrypto.b64(bytes));
                    selected.post("Attachment: "+name,false,null,f,error->runOnUiThread(()->{if(error!=null)toast(error);else refreshUi();}));
                }catch(Exception ex){runOnUiThread(()->toast(ex.getMessage()==null?"Could not read file":ex.getMessage()));}
            });
        }else if(request==SAVE){
            byte[] bytes=pendingDownload;pendingDownload=null;if(bytes==null)return;
            work.execute(()->{
                try(OutputStream out=getContentResolver().openOutputStream(uri)){
                    if(out==null)throw new IOException();out.write(bytes);runOnUiThread(()->toast("Attachment saved"));
                }catch(Exception ex){runOnUiThread(()->toast("Could not save attachment"));}
            });
        }
    }
    private void toast(String s){if(!destroyed)Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
    @Override protected void onDestroy(){destroyed=true;handler.removeCallbacks(refresh);work.shutdownNow();super.onDestroy();}
}
