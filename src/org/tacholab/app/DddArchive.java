package org.tacholab.app;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/** The original stays outside the WebView ledger, including after import/export. */
final class DddArchive {
    static File write(File dir, String prefix, byte[] bytes) throws IOException {
        if(bytes==null || bytes.length==0 || bytes.length>1048576 ||
                prefix==null || !prefix.matches("card_[A-Za-z0-9_-]{1,50}"))
            throw new IOException("invalid DDD archive input");
        if(!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("archive unavailable");
        File temp=File.createTempFile(prefix,".part",dir);
        File target=new File(dir,temp.getName().replaceFirst("\\.part$",".ddd"));
        try {
            try(FileOutputStream out=new FileOutputStream(temp)){
                out.write(bytes);
                out.flush();
                out.getFD().sync();
            }
            if(target.exists() || !temp.renameTo(target)) throw new IOException("archive publish failed");
            return target;
        } finally {
            if(temp.exists()) temp.delete();
        }
    }
}
