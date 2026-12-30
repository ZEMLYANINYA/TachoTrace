package org.tacholab.app;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
public class DddArchiveTest {
    public static void main(String[] args) throws Exception {
        File dir=Files.createTempDirectory("ddd-archive-test").toFile();
        try{
            byte[] data={1,2,3,4};
            File a=DddArchive.write(dir,"card_test_",data);
            File b=DddArchive.write(dir,"card_test_",data);
            if(a.equals(b)||!a.getName().endsWith(".ddd")||!Arrays.equals(data,Files.readAllBytes(a.toPath()))||
                dir.listFiles().length!=2)throw new AssertionError("archive bytes or names");
            try{DddArchive.write(dir,"card_test_",new byte[0]);throw new AssertionError("empty accepted");}catch(IOException expected){}
            try{DddArchive.write(dir,"card_test_",new byte[1048577]);throw new AssertionError("oversize accepted");}catch(IOException expected){}
            if(dir.listFiles().length!=2)throw new AssertionError("unexpected partial file");
            System.out.println("DDD archive regressions passed");
        }finally{for(File f:dir.listFiles())f.delete();dir.delete();}
    }
}
