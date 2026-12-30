package org.tacholab.app;

import android.content.Intent;
import android.app.Activity;
import android.app.AlertDialog;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.Comparator;
import android.net.Uri;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import org.json.JSONObject;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Narrow, local-only handoff. The BLE transport and native download screen are from main.
 * Keep original DDDs independently of the WebView ledger and SAF exports. */
final class FleetBleBridge {
    static final int SAVE_PENDING=301;
    private static final int MAX=1048576, CHUNK=12288;
    private static final long TIMEOUT=30000L;
    private final OcrActivity activity;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private boolean ready, busy, closed, exporting;
    private String exportPath;
    private long deadline, epoch;
    private String pendingPath;
    private File source;
    private byte[] bytes;

    FleetBleBridge(OcrActivity a){activity=a;}
    private SharedPreferences prefs(){return activity.getSharedPreferences(DownloadActivity.PREFS,0);}
    void pageReady(){
        if(closed)return;
        ready=true;
        activity.eval("window.FleetDdd&&window.FleetDdd.nativeAvailable()");
        resume();
    }
    void resume(){if(ready&&!busy&&!closed&&!exporting&&pending()!=null)retry();}
    void open(){
        if(closed||busy||exporting)return;
        if(pending()!=null){activity.eval("window.FleetDdd&&window.FleetDdd.failure()");return;}
        activity.startActivity(new Intent(activity,BleActivity.class));
    }
    private String pending(){return prefs().getString(DownloadActivity.PENDING_IMPORT,null);}
    void retry(){
        if(!ready||busy||closed||exporting||!activity.trustedPage())return;
        String path=pending();if(path==null)return;
        busy=true;final long token=++epoch;pendingPath=path;deadline=SystemClock.elapsedRealtime()+TIMEOUT;
        ui.postDelayed(timeout,TIMEOUT);
        worker.execute(()->{
            try{
                File f=checkedFile(path);
                byte[] b=new byte[(int)f.length()];
                try(DataInputStream in=new DataInputStream(new FileInputStream(f))){
                    in.readFully(b);if(in.read()!=-1)throw new IllegalArgumentException();
                }
                long at=f.lastModified();
                ui.post(()->{if(active(path,token)){source=f;bytes=b;begin(at,token);}});
            }catch(Exception|OutOfMemoryError e){ui.post(()->{if(active(path,token))fail();});}
        });
    }
    private File checkedFile(String path) throws Exception {
        File dir=new File(activity.getFilesDir(),"downloads").getCanonicalFile();
        File f=new File(path).getCanonicalFile();
        if(!dir.equals(f.getParentFile())||!f.getName().matches("card_[A-Za-z0-9_.-]{1,100}\\.ddd")||
                !f.isFile()||f.length()<=0||f.length()>MAX)throw new IllegalArgumentException();
        return f;
    }
    void savePending(){
        if(!ready||busy||closed||exporting)return;
        String path=pending();if(path!=null)saveFile(path);
    }
    private void saveFile(String path){
        if(!ready||busy||closed||exporting)return;
        try{
            File f=checkedFile(path);
            Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("application/octet-stream");i.putExtra(Intent.EXTRA_TITLE,f.getName());
            exportPath=path;exporting=true;
            activity.startActivityForResult(i,SAVE_PENDING);
        }catch(Exception e){exporting=false;exportPath=null;if(path.equals(pending()))activity.eval("window.FleetDdd&&window.FleetDdd.failure()");else Toast.makeText(activity,"Не удалось открыть экспорт.",Toast.LENGTH_LONG).show();}
    }
    void saveResult(int result,Intent data){
        if(!exporting||closed)return;
        final String path=exportPath;
        Uri uri=data==null?null:data.getData();
        if(result!=Activity.RESULT_OK||uri==null||!"content".equals(uri.getScheme())){
            exporting=false;exportPath=null;if(path.equals(pending()))activity.eval("window.FleetDdd&&window.FleetDdd.failure()");return;
        }
        worker.execute(()->{
            File f=null;boolean ok=false;
            try {
                f=checkedFile(path);
                try(FileInputStream in=new FileInputStream(f);OutputStream out=activity.getContentResolver().openOutputStream(uri,"wt")){
                    if(out==null)throw new IllegalArgumentException();
                    byte[] buf=new byte[8192];int n;long total=0;
                    while((n=in.read(buf))!=-1){total+=n;if(total>MAX)throw new IllegalArgumentException();out.write(buf,0,n);}
                    if(total!=f.length())throw new IllegalArgumentException();
                    out.flush();
                }
                ok=true;
            }catch(Exception ignored){}
            final boolean saved=ok;
            ui.post(()->{
                if(closed)return;
                exporting=false;exportPath=null;
                if(saved&&path.equals(pending())&&prefs().edit().remove(DownloadActivity.PENDING_IMPORT).commit()){
                    activity.eval("window.FleetDdd&&window.FleetDdd.exported()");
                }else if(saved)Toast.makeText(activity,"Файл скопирован; оригинал в архиве.",Toast.LENGTH_LONG).show();
                else if(path.equals(pending()))activity.eval("window.FleetDdd&&window.FleetDdd.failure()");
                else Toast.makeText(activity,"Не удалось сохранить файл.",Toast.LENGTH_LONG).show();
            });
        });
    }
    void archive(){
        if(!ready||busy||closed||exporting)return;
        File[] files=new File(activity.getFilesDir(),"downloads").listFiles();
        ArrayList<File> valid=new ArrayList<>();
        if(files!=null)for(File f:files)try{valid.add(checkedFile(f.getPath()));}catch(Exception ignored){}
        valid.sort(Comparator.comparingLong(File::lastModified).reversed());
        if(valid.isEmpty()){new AlertDialog.Builder(activity).setMessage("Архив DDD пуст.").setPositiveButton("OK",null).show();return;}
        String[] labels=new String[valid.size()];
        for(int i=0;i<labels.length;i++)labels[i]=valid.get(i).getName()+" ("+valid.get(i).length()/1024+" КБ)";
        new AlertDialog.Builder(activity).setTitle("Оригиналы DDD").setItems(labels,(d,i)->archiveActions(valid.get(i))).setNegativeButton("Закрыть",null).show();
    }
    private void archiveActions(File file){
        if(busy||closed||exporting)return;
        String path=file.getPath();
        new AlertDialog.Builder(activity).setTitle(file.getName())
            .setItems(new String[]{"Импортировать в журнал","Сохранить копию","Удалить оригинал"},(d,i)->{
                if(busy||closed||exporting)return;
                if(i==0){
                    String current=pending();
                    if(current!=null&&!current.equals(path)){Toast.makeText(activity,"Сначала обработай ожидающий DDD.",Toast.LENGTH_LONG).show();return;}
                    if(!prefs().edit().putString(DownloadActivity.PENDING_IMPORT,path).commit()){Toast.makeText(activity,"Не удалось создать задачу импорта.",Toast.LENGTH_LONG).show();return;}
                    retry();
                }else if(i==1)saveFile(path);
                else new AlertDialog.Builder(activity).setMessage("Удалить оригинал? Если копии нет, восстановить файл нельзя.")
                    .setNegativeButton("Отмена",null).setPositiveButton("Удалить",(a,b)->{
                        if(busy||closed||exporting)return;
                        try{
                            File checked=checkedFile(path);
                            if(path.equals(pending())&&!prefs().edit().remove(DownloadActivity.PENDING_IMPORT).commit())throw new IllegalStateException();
                            if(!checked.delete())throw new IllegalStateException();
                            if(pending()==null)activity.eval("window.FleetDdd&&window.FleetDdd.recovered()");
                            Toast.makeText(activity,"Оригинал удалён.",Toast.LENGTH_SHORT).show();
                        }catch(Exception e){Toast.makeText(activity,"Не удалось удалить оригинал.",Toast.LENGTH_LONG).show();}
                    }).show();
            }).setNegativeButton("Закрыть",null).show();
    }
    private boolean active(String path,long token){return token==epoch&&!closed&&busy&&path!=null&&path.equals(pendingPath);}
    private final Runnable timeout=()->{if(busy&&!closed)fail();};
    private boolean active(long token){return token==epoch&&busy&&!closed&&activity.trustedPage()&&SystemClock.elapsedRealtime()<=deadline;}
    private void begin(long at,long token){
        if(!active(token))return;
        String js="window.FleetDdd&&window.FleetDdd.begin("+JSONObject.quote(source.getName())+","+bytes.length+","+at+")";
        if(!activity.evalWithResult(js,r->{if(!active(token))return;if("true".equals(r))send(0,token);else fail();}))fail();
    }
    private void send(int offset,long token){
        if(!active(token))return;
        if(offset==bytes.length){
            if(!activity.evalWithResult("window.FleetDdd&&window.FleetDdd.finish()",r->{
                if(!active(token))return;if("true".equals(r))poll(token);else fail();
            }))fail();
            return;
        }
        int count=Math.min(CHUNK,bytes.length-offset);
        String encoded=Base64.encodeToString(bytes,offset,count,Base64.NO_WRAP);
        String js="window.FleetDdd&&window.FleetDdd.append("+offset+","+JSONObject.quote(encoded)+")";
        if(!activity.evalWithResult(js,r->{if(!active(token))return;if("true".equals(r))send(offset+count,token);else fail();}))fail();
    }
    private void poll(long token){
        if(!active(token))return;
        if(!activity.evalWithResult("window.FleetDdd&&window.FleetDdd.state()",r->{
            if(!active(token))return;
            if("\"ok\"".equals(r))success();
            else if("\"reading\"".equals(r))ui.postDelayed(()->poll(token),100);
            else fail();
        }))fail();
    }
    private void success(){
        // A WebView acknowledgement is not a durability guarantee. Retain original.
        if(pendingPath.equals(pending())){
            if(!prefs().edit().remove(DownloadActivity.PENDING_IMPORT).commit()){fail();return;}
        }
        activity.eval("window.FleetDdd&&window.FleetDdd.recovered()");
        reset();
    }
    private void fail(){
        if(closed)return;
        activity.eval("window.FleetDdd&&window.FleetDdd.abort();window.FleetDdd&&window.FleetDdd.failure()");
        reset();
    }
    private void reset(){++epoch;ui.removeCallbacksAndMessages(null);busy=false;source=null;bytes=null;pendingPath=null;}
    void close(){closed=true;exporting=false;exportPath=null;reset();worker.shutdownNow();}
}
