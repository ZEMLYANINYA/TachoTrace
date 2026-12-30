package org.tacholab.app;

import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import org.json.JSONObject;
import org.json.JSONArray;

import java.io.File;
import java.io.InputStream;
import java.util.Locale;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Optional bundled on-device OCR. Only local content URI and private temporary camera file.
 * No general-purpose JS bridge. All recognized text is ephemeral. */
public class OcrActivity extends MainActivity {
    private static final int SCAN_GALLERY=201, SCAN_CAMERA=202;
    private static final int MAX_SIDE=3200, MAX_TEXT=32000;
    private static final long MAX_PIXELS=8000000L;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private File cameraFile;
    private Uri cameraUri;
    private boolean busy, destroyed;
    private TextRecognizer recognizer;
    private Bitmap scanBitmap, contrastBitmap;
    private final FleetBleBridge ble=new FleetBleBridge(this);

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // A previous process may have died while its private camera file existed.
        // Do not touch current gallery photos and do not retain temporary receipt images.
        File dir=new File(getCacheDir(),"receipt_camera");
        File[] files=dir.listFiles();
        if(files!=null)for(File f:files)if(f.isFile())f.delete();
    }
    @Override protected void onReceiptPageReady() {
        eval("window.FleetReceipt&&window.FleetReceipt.nativeAvailable()");
        ble.pageReady();
    }
    @Override protected void onResume() {super.onResume();ble.resume();}
    @Override protected void onBluetoothCommand(boolean retry) {
        if(busy||destroyed||!trustedPage())return;
        if(retry)ble.retry();else ble.open();
    }
    @Override protected void onBluetoothArchive() {if(!busy&&!destroyed&&trustedPage())ble.archive();}
    @Override protected void onBluetoothSavePending() {if(!busy&&!destroyed&&trustedPage())ble.savePending();}
    @Override protected void onReceiptCommand(boolean camera) {
        if(busy||destroyed||!trustedPage())return;
        busy=true;
        try {
            if(camera) {
                File dir=new File(getCacheDir(),"receipt_camera");
                if(!dir.isDirectory()&&!dir.mkdirs())throw new IllegalStateException();
                cameraFile=File.createTempFile("receipt-",".jpg",dir);
                cameraUri=FileProvider.getUriForFile(this,getPackageName()+".receipts",cameraFile);
                Intent i=new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                i.putExtra(MediaStore.EXTRA_OUTPUT,cameraUri);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                i.setClipData(ClipData.newRawUri("receipt",cameraUri));
                startActivityForResult(i,SCAN_CAMERA);
            } else {
                Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.setType("image/*");i.addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(i,SCAN_GALLERY);
            }
        } catch(Exception e){finishScan("failed",null);}
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request==FleetBleBridge.SAVE_PENDING){ble.saveResult(result,data);return;}
        if(request!=SCAN_GALLERY&&request!=SCAN_CAMERA)return;
        if(!busy||result!=RESULT_OK){finishScan("cancelled",null);return;}
        Uri uri=request==SCAN_CAMERA?cameraUri:data==null?null:data.getData();
        if(uri==null||!"content".equals(uri.getScheme())){finishScan("failed",null);return;}
        worker.execute(()->{
            Bitmap bitmap=null;int rotation=0;
            try {
                BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
                try(InputStream in=getContentResolver().openInputStream(uri)){if(in==null)throw new IllegalArgumentException();BitmapFactory.decodeStream(in,null,bounds);}
                int w=bounds.outWidth,h=bounds.outHeight;
                if(w<=0||h<=0||w>30000||h>30000)throw new IllegalArgumentException();
                int sample=1;
                while((w/sample)>MAX_SIDE||(h/sample)>MAX_SIDE||(long)(w/sample)*(h/sample)>MAX_PIXELS)sample*=2;
                BitmapFactory.Options opts=new BitmapFactory.Options();opts.inSampleSize=sample;opts.inPreferredConfig=Bitmap.Config.ARGB_8888;
                try(InputStream in=getContentResolver().openInputStream(uri)){if(in==null)throw new IllegalArgumentException();bitmap=BitmapFactory.decodeStream(in,null,opts);}
                if(bitmap==null||(long)bitmap.getWidth()*bitmap.getHeight()>MAX_PIXELS)throw new IllegalArgumentException();
                try(InputStream in=getContentResolver().openInputStream(uri)){
                    if(in!=null){int exif=new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION,ExifInterface.ORIENTATION_NORMAL);
                        if(exif==ExifInterface.ORIENTATION_ROTATE_90)rotation=90;
                        else if(exif==ExifInterface.ORIENTATION_ROTATE_180)rotation=180;
                        else if(exif==ExifInterface.ORIENTATION_ROTATE_270)rotation=270;}
                }catch(Exception ignored){}
                final Bitmap decoded=bitmap;final int first=rotation;
                runOnUiThread(()->{
                    cleanupPhoto();
                    if(destroyed){decoded.recycle();return;}
                    scanBitmap=decoded;
                    try{
                        recognizer=TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
                        recognize(first,0,null);
                    }catch(RuntimeException e){finishScan("failed",null);}
                });
            }catch(Exception|OutOfMemoryError e){
                if(bitmap!=null)bitmap.recycle();
                runOnUiThread(()->finishScan("failed",null));
            }
        });
    }
    // Four orientations, ranked by recognizable receipt markers rather than just text length.
    private static int score(String raw){
        String s=raw.toLowerCase(Locale.ROOT);
        int n=Math.min(raw.length()/100,10);
        if(s.matches("(?s).*\\b(?:dkv|as\\s*24)\\b.*"))n+=7;
        if(s.matches("(?s).*\\b(?:diesel|ad\\s*blue|die_\\d+|adb_\\d+)\\b.*"))n+=6;
        if(s.matches("(?s).*\\b\\d{2}[./]\\d{2}[./]\\d{2,4}\\s+\\d{2}:\\d{2}.*"))n+=5;
        if(s.matches("(?s).*\\b(?:quantity|ilosc|ilość|odometer|licznika|gesamtbetrag|beleg)\\b.*"))n+=5;
        if(s.matches("(?s).*\\b\\d+[.,]\\s*\\d{1,3}\\s*(?:l\\b|eur\\b).*"))n+=3;
        return n;
    }
    private static class Scan {
        final String raw, rows;
        final int rotation, points;
        Scan(Text text,int angle) {
            raw=text.getText();
            rows=rowText(text);
            rotation=angle;
            points=Math.max(score(raw),score(rows));
        }
    }
    // ML Kit may split the left label and right numeric column into separate blocks.
    // Reconstruct nearby horizontal rows, preserving the original text as another candidate.
    private static String rowText(Text text) {
        List<Text.Line> lines=new ArrayList<>();
        for(Text.TextBlock block:text.getTextBlocks())
            for(Text.Line line:block.getLines())
                if(line.getBoundingBox()!=null&&line.getBoundingBox().height()>0)lines.add(line);
        lines.sort(Comparator.comparingInt(l->l.getBoundingBox().centerY()));
        StringBuilder out=new StringBuilder();
        List<Text.Line> row=new ArrayList<>();
        Rect anchor=null;
        for(Text.Line line:lines) {
            Rect box=line.getBoundingBox();
            if(anchor!=null&&Math.abs(box.centerY()-anchor.centerY())>0.38*Math.min(box.height(),anchor.height())){
                appendRow(out,row);
                row.clear();anchor=null;
            }
            if(anchor==null)anchor=box;
            row.add(line);
        }
        appendRow(out,row);
        String result=out.toString();
        return result.length()<=MAX_TEXT?result:"";
    }
    private static void appendRow(StringBuilder out,List<Text.Line> row){
        if(row.isEmpty())return;
        row.sort(Comparator.comparingInt(l->l.getBoundingBox().left));
        if(out.length()>0)out.append('\n');
        boolean first=true;
        for(Text.Line line:row){
            if(!first)out.append(' ');
            out.append(line.getText());first=false;
        }
    }
    private void recognize(int first,int attempt,Scan best){
        if(destroyed){releaseRecognition();return;}
        if(attempt==4){
            if(best==null||best.raw.isEmpty())finishScan("failed",null);
            else enhance(best);
            return;
        }
        try{
            int angle=(first+attempt*90)%360;
            InputImage img=InputImage.fromBitmap(scanBitmap,angle);
            recognizer.process(img).addOnCompleteListener(task->{
                Scan next=best;
                if(task.isSuccessful()){
                    Scan candidate=new Scan(task.getResult(),angle);
                    if(!candidate.raw.isEmpty()&&candidate.raw.length()<=MAX_TEXT&&
                        (next==null||candidate.points>next.points))next=candidate;
                }
                recognize(first,attempt+1,next);
            });
        }catch(RuntimeException e){if(best==null)finishScan("failed",null);else deliver(best,null);}
    }
    // A second pass on monochrome high-contrast pixels can recover faint thermal print.
    // It is optional: failures/OOM fall back to the original recognition.
    private void enhance(Scan best){
        try {
            contrastBitmap=Bitmap.createBitmap(scanBitmap.getWidth(),scanBitmap.getHeight(),Bitmap.Config.ARGB_8888);
            ColorMatrix gray=new ColorMatrix();
            gray.setSaturation(0f);
            float gain=1.5f, offset=128f*(1f-gain);
            ColorMatrix boost=new ColorMatrix(new float[]{
                gain,0,0,0,offset, 0,gain,0,0,offset, 0,0,gain,0,offset, 0,0,0,1,0
            });
            gray.postConcat(boost);
            Paint paint=new Paint();
            paint.setColorFilter(new ColorMatrixColorFilter(gray));
            new Canvas(contrastBitmap).drawBitmap(scanBitmap,0,0,paint);
            recognizer.process(InputImage.fromBitmap(contrastBitmap,best.rotation)).addOnCompleteListener(task->{
                Scan extra=null;
                if(task.isSuccessful()){
                    Scan candidate=new Scan(task.getResult(),best.rotation);
                    if(!candidate.raw.isEmpty()&&candidate.raw.length()<=MAX_TEXT)extra=candidate;
                }
                deliver(best,extra);
            });
        }catch(RuntimeException|OutOfMemoryError e){deliver(best,null);}
    }
    private void deliver(Scan primary,Scan extra){
        JSONArray variants=new JSONArray();
        if(!primary.rows.isEmpty()&&!primary.rows.equals(primary.raw))variants.put(primary.rows);
        if(extra!=null){
            if(!extra.raw.equals(primary.raw))variants.put(extra.raw);
            if(!extra.rows.isEmpty()&&!extra.rows.equals(extra.raw)&&!extra.rows.equals(primary.rows))
                variants.put(extra.rows);
        }
        finishScan("ok",primary.raw,variants);
    }
    private void cleanupPhoto(){
        if(cameraUri!=null){try{revokeUriPermission(cameraUri,Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);}catch(RuntimeException ignored){}}
        cameraUri=null;
        if(cameraFile!=null){cameraFile.delete();cameraFile=null;}
    }
    private void releaseRecognition(){
        if(recognizer!=null){recognizer.close();recognizer=null;}
        if(scanBitmap!=null){scanBitmap.recycle();scanBitmap=null;}
        if(contrastBitmap!=null){contrastBitmap.recycle();contrastBitmap=null;}
    }
    private void finishScan(String status,String raw){finishScan(status,raw,new JSONArray());}
    private void finishScan(String status,String raw,JSONArray variants){
        busy=false;cleanupPhoto();releaseRecognition();
        if(destroyed)return;
        if(raw==null)eval("window.FleetReceipt&&window.FleetReceipt.nativeResult('"+status+"')");
        else {
            // JSON-quote every OCR character, including line terminators, without evaluating it as code.
            String safe=JSONObject.quote(raw).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
            String alternatives=variants.toString().replace("\u2028","\\u2028").replace("\u2029","\\u2029");
            eval("window.FleetReceipt&&window.FleetReceipt.nativeResult('ok',"+safe+","+alternatives+")");
        }
    }
    @Override protected void onDestroy(){
        destroyed=true;busy=false;worker.shutdown();ble.close();
        // An in-flight ML Kit task still owns its bitmap; completion releases it.
        if(recognizer==null)releaseRecognition();
        cleanupPhoto();super.onDestroy();
    }
}
